#!/usr/bin/env bash
# Runs the typecheck and the tests of the backend packages on Linux, for one commit.
# `npm run check:linux` pipes `git archive HEAD` into this script inside WSL. Everything
# the run makes lies in one folder of the home folder; it is removed at the end, and the
# script proves that no process is left and that nothing else in the home folder changed,
# except where GitHub Actions runners and installs by bun write at any time: a change there is
# printed and not counted.
set -euo pipefail

readonly NODE_VERSION=24.21.0
readonly NODE_SHA256=fd8e59d5a511510f6a298afb548f18c7d2b1be404d8b4a27d94fbe49f56cb2d6
readonly NODE_ROOT=/opt/mythori
readonly NODE_BIN=$NODE_ROOT/node-v$NODE_VERSION-linux-x64/bin
# The same major version as the PostgreSQL the program carries on Windows.
readonly POSTGRES_MAJOR=18
readonly POSTGRES_BIN=/usr/lib/postgresql/$POSTGRES_MAJOR/bin
readonly POSTGRES_UNIT=postgresql.service
# A run's lock is its folder in the user's home, so a unit under this name is this run's
# own or one an earlier run of the same user left behind. Another user's install has
# another name and is never stopped from here.
readonly INSTALL_UNIT="mythori-check-install-$UID.service"
readonly INSTALL_STEP_SECONDS=600
readonly INSTALL_STOP_SECONDS=10
readonly PGDG_SOURCE=/etc/apt/sources.list.d/pgdg.sources
readonly PGDG_SETUP=/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
readonly CLUSTER_CONFIG=/etc/postgresql-common/createcluster.conf
readonly CLUSTER_SETTING='create_main_cluster = false'
readonly CLUSTER_DROP_IN=/etc/postgresql-common/createcluster.d/mythori-check.conf
readonly APT_OPTIONS=(-y --no-install-recommends -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
readonly REAL_HOME=$HOME
readonly WORK=$REAL_HOME/mythori-check
readonly SCOPE=mythori-check.scope
SCRIPT=$(realpath "${BASH_SOURCE[0]}")
readonly SCRIPT
readonly SETTLE_TENTHS=20
readonly STOP_WAIT_TENTHS=50
readonly PACKAGES=(-w @mythori/shared -w @mythori/data -w @mythori/machine -w @mythori/system -w @mythori/backend -w @mythori/lint)
# What the npm of NODE_VERSION answers to a dry run of the install when nothing is left
# to add, change or remove. A new npm with another answer fails a complete install here;
# then this text is replaced by the new answer.
readonly INSTALL_COMPLETE='{
  "add": [],
  "added": 0,
  "audited": 0,
  "change": [],
  "changed": 0,
  "funding": 0,
  "remove": [],
  "removed": 0
}'

start_time=''
home_names_before=''
steps_pid=''
packages_before_install=''
distribution_changes=()
# What read_home_mounts read last.
home_mount_options=''
mounts_inside=()

fail() {
  local code=$1
  shift
  echo "check-linux: $*" >&2
  exit "$code"
}

print_each() {
  local label=$1
  local lines=$2
  local line
  if [[ -z $lines ]]; then
    return
  fi
  while IFS= read -r line; do
    echo "check-linux: $label: $line"
  done <<< "$lines"
}

# One line for each path; nothing for none. It reads its arguments, so unlike print_each it
# needs no temporary file however long the list is.
print_paths() {
  local label=$1
  local path
  shift
  for path in "$@"; do
    printf 'check-linux: %s: %s\n' "$label" "$path"
  done
}

# One line for each folder of the array named: how many paths changed there. Nothing for none.
print_counts() {
  local label=$1
  local -n folders=$2
  local folder
  for folder in "${!folders[@]}"; do
    printf 'check-linux: %s: %s changed in %s\n' "$label" "${folders[$folder]}" "$folder"
  done
}

home_names() {
  find "$REAL_HOME" -mindepth 1 -maxdepth 1 ! -name mythori-check -printf '%f\n' | LC_ALL=C sort
}

scope_state() {
  systemctl --user is-active "$SCOPE" 2>&1
}

# Empty when the scope does not exist.
scope_cgroup() {
  systemctl --user show --property=ControlGroup --value "$SCOPE"
}

refuse_live_scope() {
  local state
  state=$(scope_state) || true
  case $state in
    inactive) ;;
    active | activating | deactivating)
      fail 2 "processes of another run are alive: another run is going, or one was killed." \
        "If no run is going, stop them: wsl.exe -d ${WSL_DISTRO_NAME:-<distribution>} -- systemctl --user stop $SCOPE"
      ;;
    *)
      fail 2 "the run needs the systemd user manager to track its processes; systemctl said: $state"
      ;;
  esac
}

install_node() {
  local url=https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz
  local archive=$WORK/node.tar.xz
  local actual_sha256
  echo "check-linux: downloading $url"
  curl -fsSL -o "$archive" "$url" < /dev/null || fail 1 "could not download $url"
  actual_sha256=$(sha256sum "$archive")
  actual_sha256=${actual_sha256%% *}
  if [[ $actual_sha256 != "$NODE_SHA256" ]]; then
    fail 1 "the Node archive has SHA-256 $actual_sha256, expected $NODE_SHA256"
  fi
  sudo -n mkdir -p "$NODE_ROOT" < /dev/null ||
    fail 1 "sudo -n failed: installing Node into $NODE_ROOT needs sudo without a password"
  sudo -n tar -xJf "$archive" -C "$NODE_ROOT" --no-same-owner < /dev/null ||
    fail 1 "sudo -n tar failed: could not unpack Node into $NODE_ROOT"
  echo "check-linux: installed Node v$NODE_VERSION into $NODE_ROOT (it stays)"
}

ensure_node() {
  if [[ ! -x $NODE_BIN/node ]]; then
    install_node
  fi
  export PATH="$NODE_BIN:$PATH"
  echo "check-linux: node $(node --version)"
}

install_unit_state() {
  systemctl is-active "$INSTALL_UNIT" 2>&1
}

# Every root step runs as a service unit: it has no terminal, so no package can ask a
# question and wait for the answer, and systemd stops the step at its deadline.
run_as_root() {
  local status=0
  local state
  echo "check-linux: as root: $*"
  sudo -n systemd-run --wait --pipe --collect --expand-environment=no \
    --unit="$INSTALL_UNIT" \
    -p RuntimeMaxSec="$INSTALL_STEP_SECONDS" -p TimeoutStopSec="$INSTALL_STOP_SECONDS" \
    -E DEBIAN_FRONTEND=noninteractive \
    -- "$@" < /dev/null || status=$?
  state=$(install_unit_state) || true
  if [[ $state != inactive ]]; then
    fail 1 "the install step $INSTALL_UNIT did not end; systemctl said: $state"
  fi
  if [[ $status -ne 0 ]]; then
    fail 1 "FAILED as root: $* (exit $status; a step is stopped after $INSTALL_STEP_SECONDS seconds)"
  fi
}

# Empty when dpkg does not know the package.
package_status() {
  dpkg-query -W -f='${Status}' "$1" 2> /dev/null || true
}

installed_packages() {
  dpkg-query -W -f='${Package} ${Version} ${db:Status-Abbrev}\n' | LC_ALL=C sort
}

is_cluster_drop_in_written() {
  [[ -f $CLUSTER_DROP_IN && $(< "$CLUSTER_DROP_IN") == "$CLUSTER_SETTING" ]]
}

is_postgres_installed() {
  local package program
  for package in postgresql-common "postgresql-$POSTGRES_MAJOR"; do
    if [[ $(package_status "$package") != 'install ok installed' ]]; then
      return 1
    fi
  done
  for program in initdb postgres pg_ctl; do
    if [[ ! -x $POSTGRES_BIN/$program ]]; then
      return 1
    fi
  done
  is_cluster_drop_in_written
}

list_clusters() {
  pg_lsclusters -h "$@" < /dev/null
}

# The drop-in keeps the packages from making a cluster: the tests start their own server.
write_cluster_drop_in() {
  local draft=$WORK/cluster-drop-in.conf
  local effect='a PostgreSQL server package installed here later makes no cluster by itself'
  if is_cluster_drop_in_written; then
    return
  fi
  echo "$CLUSTER_SETTING" > "$draft"
  run_as_root install -D -m 0644 "$draft" "$CLUSTER_DROP_IN"
  distribution_changes+=("wrote $CLUSTER_DROP_IN: $CLUSTER_SETTING ($effect)")
}

add_pgdg_source() {
  if [[ ! -x $PGDG_SETUP ]]; then
    run_as_root apt-get update
    run_as_root apt-get install "${APT_OPTIONS[@]}" postgresql-common
  fi
  if [[ -e $PGDG_SOURCE ]]; then
    run_as_root apt-get update
    return
  fi
  # The setup script runs apt-get update itself.
  run_as_root "$PGDG_SETUP" -y
  distribution_changes+=("added the apt source $PGDG_SOURCE")
}

# Never fails: the cleanup also calls it, for an install that stopped partway.
report_distribution_changes() {
  local packages_after new_packages
  local list_status=0
  packages_after=$(installed_packages) || list_status=$?
  if [[ $list_status -eq 0 ]]; then
    new_packages=$(LC_ALL=C comm -13 <(echo "$packages_before_install") <(echo "$packages_after"))
    print_each 'changed in the distribution' "$new_packages"
  else
    echo 'check-linux: changed in the distribution: the package list could not be read'
  fi
  print_each 'changed in the distribution' "$(printf '%s\n' "${distribution_changes[@]}")"
  packages_before_install=''
}

# The install changes the whole distribution's PostgreSQL, so it never runs beside
# clusters that someone else made.
refuse_foreign_clusters() {
  local clusters
  if ! command -v pg_lsclusters > /dev/null; then
    return
  fi
  clusters=$(list_clusters) || fail 1 'pg_lsclusters -h failed'
  if [[ -z $clusters ]]; then
    return
  fi
  print_each 'a cluster exists' "$clusters"
  fail 1 'this distribution has PostgreSQL clusters of its own, or an earlier run of this check' \
    'was cut off after its install made one. The install would move its' \
    'PostgreSQL packages to apt.postgresql.org, keep new server packages from making a cluster' \
    "and disable $POSTGRES_UNIT, so the check does not install here."
}

unit_property() {
  systemctl show --property="$1" --value "$POSTGRES_UNIT"
}

# True when the unit's file is the one the package postgresql-common installed, with the
# contents the package recorded for it, and no drop-in changes it. The same file alone
# is not enough: a package's file can be edited in place.
is_package_unit() {
  local fragment=$1
  local drop_ins=$2
  local package_sums loaded_sum sum path
  if [[ -n $drop_ins ]]; then
    return 1
  fi
  # A failed read means the package is not installed, so the unit is not its own.
  package_sums=$(dpkg-query --control-show postgresql-common md5sums 2> /dev/null) || return 1
  loaded_sum=$(md5sum < "$fragment") || return 1
  loaded_sum=${loaded_sum%% *}
  while read -r sum path; do
    if [[ $path == */"$POSTGRES_UNIT" && /$path -ef $fragment && $sum == "$loaded_sum" ]]; then
      return 0
    fi
  done <<< "$package_sums"
  return 1
}

# The install stops and disables the unit, so it never runs beside a unit that someone
# else wrote or changed: such a unit may run a server the clusters list does not show.
# A pending reload (NeedDaemonReload) is not tested: between a package's unpack and its
# setup systemd always reports one, and that is the state the next run must be able to
# finish.
refuse_foreign_unit() {
  local load_state fragment drop_ins
  load_state=$(unit_property LoadState) || fail 1 "could not read the load state of $POSTGRES_UNIT"
  if [[ $load_state == not-found ]]; then
    return
  fi
  fragment=$(unit_property FragmentPath) || fail 1 "could not read the unit file of $POSTGRES_UNIT"
  drop_ins=$(unit_property DropInPaths) || fail 1 "could not read the drop-ins of $POSTGRES_UNIT"
  if [[ $load_state == loaded ]] && is_package_unit "$fragment" "$drop_ins"; then
    return
  fi
  echo "check-linux: $POSTGRES_UNIT: load state $load_state, file '$fragment', drop-ins '$drop_ins'"
  fail 1 "$POSTGRES_UNIT in this distribution is not the unit as the package postgresql-common" \
    'ships it. The install would stop and disable it, so the check does not install here.'
}

# The drop-in decides only when the config reads its folder and no later file in it says
# otherwise, so the install asks the package's own reader for the value in effect.
refuse_cluster_creation() {
  local value=''
  if command -v pg_conftool > /dev/null; then
    value=$(pg_conftool "$CLUSTER_CONFIG" show -bs create_main_cluster < /dev/null) || value=''
  fi
  if [[ $value == off ]]; then
    return
  fi
  fail 1 "create_main_cluster is '${value:-not set}' in $CLUSTER_CONFIG: another file overrides" \
    "$CLUSTER_DROP_IN or the config does not read its folder, so the server package would make" \
    'a cluster.'
}

# Only the programs, with no cluster and no service: the tests start their own server.
# Each step is skipped when its result is already there, so a run finishes an install
# that an earlier run left half done.
install_postgres() {
  echo "check-linux: installing PostgreSQL $POSTGRES_MAJOR from apt.postgresql.org"
  refuse_foreign_clusters
  refuse_foreign_unit
  packages_before_install=$(installed_packages) ||
    fail 1 'dpkg-query could not list the installed packages'
  write_cluster_drop_in
  run_as_root dpkg --force-confdef --force-confold --configure -a
  add_pgdg_source
  # Before the server package: no cluster exists here, and the check just before the
  # disable makes sure the unit is the package's own, so the disable stops nothing of
  # anyone else's; the server package's setup does not start a disabled unit. An install
  # cut off after this point is finished by the next run, because "installed" waits for
  # that package.
  if [[ $(systemctl is-enabled "$POSTGRES_UNIT" 2>&1) != disabled ]]; then
    # Again here: the unit may have come with the package in this same run.
    refuse_foreign_unit
    run_as_root systemctl disable --now "$POSTGRES_UNIT"
    distribution_changes+=("disabled and stopped $POSTGRES_UNIT")
  fi
  refuse_cluster_creation
  run_as_root apt-get install "${APT_OPTIONS[@]}" "postgresql-$POSTGRES_MAJOR"
  report_distribution_changes
  echo "check-linux: installed PostgreSQL $POSTGRES_MAJOR into $POSTGRES_BIN (it stays)"
}

ensure_postgres() {
  local clusters
  if ! is_postgres_installed; then
    install_postgres
  fi
  if ! is_postgres_installed; then
    fail 1 "PostgreSQL $POSTGRES_MAJOR is not installed as the check needs it:" \
      "postgresql-common is '$(package_status postgresql-common)'," \
      "postgresql-$POSTGRES_MAJOR is '$(package_status "postgresql-$POSTGRES_MAJOR")'"
  fi
  # On every run, for the version the install brings: a failed install that left a
  # cluster would look installed on the next run.
  clusters=$(list_clusters "$POSTGRES_MAJOR") || fail 1 "pg_lsclusters -h $POSTGRES_MAJOR failed"
  if [[ -n $clusters ]]; then
    print_each "a cluster of PostgreSQL $POSTGRES_MAJOR exists" "$clusters"
    fail 1 'the install of this check makes no cluster, so either the install went wrong or' \
      'the cluster is yours; the check cannot tell and stops. Removing a cluster deletes its data.'
  fi
  export PATH="$POSTGRES_BIN:$PATH"
  echo "check-linux: $(postgres --version)"
}

copy_commit() {
  local commit
  cat > "$WORK/repo.tar"
  commit=$(git get-tar-commit-id < "$WORK/repo.tar") || commit=''
  if [[ -z $commit ]]; then
    fail 2 'the input is not a git archive: start the check with npm run check:linux'
  fi
  echo "check-linux: commit $commit; uncommitted changes are not part of this run"
  echo "check-linux: the script itself runs from $SCRIPT, not from the commit"
  mkdir "$WORK/repo"
  tar -xf "$WORK/repo.tar" -C "$WORK/repo" || fail 1 'could not unpack the commit'
}

run_step() {
  local status=0
  echo "check-linux: running $*"
  "$@" < /dev/null || status=$?
  if [[ $status -ne 0 ]]; then
    fail 1 "FAILED: $* (exit $status)"
  fi
}

# npm ci exits 0 when an optional package could not be downloaded or unpacked, and leaves
# it out. npm is asked instead of comparing the lock file by hand, because npm alone knows
# which packages this machine should get. --ignore-scripts keeps the root package's
# scripts from running a second time and writing into the answer; --offline keeps the
# question off the network.
prove_install_complete() {
  local answer
  local status=0
  answer=$(npm ci --dry-run --json --offline --no-audit --no-fund --ignore-scripts < /dev/null) ||
    status=$?
  if [[ $status -eq 0 && $answer == "$INSTALL_COMPLETE" ]]; then
    echo 'check-linux: install complete: yes'
    return
  fi
  echo 'check-linux: install complete: NO'
  if [[ $status -ne 0 ]]; then
    fail 1 'FAILED: npm could not say whether the install is complete' \
      "(npm ci --dry-run, exit $status); its error is above"
  fi
  print_each 'npm would still' "$answer"
  fail 1 'FAILED: npm ci exited 0, but a dry run of the same install did not answer that nothing' \
    'is left to add, change or remove (its answer is above; nothing above means npm printed' \
    'nothing). npm leaves out an optional package it could not download or unpack and reports' \
    'no error: run the check again. If it fails again the same way, the package cannot be' \
    'installed here (a wrong integrity in the lock file, or an install script that fails on' \
    "Linux), or npm's answer changed with a new Node: compare it with INSTALL_COMPLETE."
}

# Runs a command where the home folder cannot be written, apart from the run's folder.
# Arguments: the home folder, the run's folder, the command. It takes two user namespaces, one
# inside the other: mount wants uid 0, so in the first the user is root and changes the
# mounts; in the second he has his own ids again, because PostgreSQL refuses to run as uid 0
# and root writes through the rights of a folder.
enter_sandbox() {
  exec unshare --user --map-root-user --mount -- \
    bash "$SCRIPT" mounts "$(id -u)" "$(id -g)" "$@"
}

# The first namespace's part: the mounts, then the second namespace with the command.
close_home() {
  local user=$1
  local group=$2
  local home=$3
  local work=$4
  shift 4
  # --rbind, because in a user namespace the kernel refuses a plain bind of a folder that has
  # mounts inside. The run's folder is bound before the home turns read-only: a bind made
  # afterwards would copy the read-only flag.
  mount --rbind -- "$home" "$home" && mount --bind -- "$work" "$work" &&
    mount -o remount,bind,ro -- "$home" ||
    fail 1 "could not make $home read-only for the steps; mount said why above"
  # A folder entered before the mounts still leads to the writable home underneath them.
  cd -P -- "$work" || fail 1 "could not enter $work"
  exec unshare --user --map-user="$user" --map-group="$group" -- "$@"
}

# Prints the path as the kernel's mount table writes it. The backslash goes first, because the
# other three bring backslashes of their own.
table_path() {
  local path=$1
  path=${path//\\/\\134}
  path=${path// /\\040}
  path=${path//$'\t'/\\011}
  path=${path//$'\n'/\\012}
  printf '%s' "$path"
}

# Reads from the mount table how the home folder is mounted and what is mounted inside it, as
# the table writes both. Fails when the table cannot be opened or holds no line.
read_home_mounts() {
  local table=${2:-/proc/self/mountinfo}
  local at id parent device root point options rest
  local lines=0
  at=$(table_path "$1")
  home_mount_options=''
  mounts_inside=()
  while read -r id parent device root point options rest; do
    lines=$((lines + 1))
    if [[ $point == "$at" ]]; then
      # The last line wins: a later mount at the same place lies on top of the earlier one.
      home_mount_options=$options
    elif [[ $point == "$at"/* ]]; then
      mounts_inside+=("$point")
    fi
  done < "$table" || return 1
  ((lines > 0))
}

# Proves that whoever runs it cannot write the home folder outside the run's folder. It reads
# the kernel's table and not the status of the mount commands, because mount can exit 0 and
# change nothing: its `ro=recursive` does so in this distribution. The table comes before the
# try, so where the sandbox is not up nothing is made in the home folder.
prove_home_closed() {
  local label='home folder closed to the steps:'
  local home work probe
  home=$(realpath -e -- "$1") && work=$(realpath -e -- "$2") ||
    fail 1 "$label NOT PROVEN, $1 or $2 is not there"
  read_home_mounts "$home" || fail 1 "$label NOT PROVEN, the mount table could not be read"
  if [[ -z $home_mount_options ]]; then
    fail 1 "$label NO, nothing is mounted at $home"
  fi
  if [[ $home_mount_options != ro && $home_mount_options != ro,* ]]; then
    fail 1 "$label NO, $home is mounted for writing ($home_mount_options)"
  fi
  # A mount inside the home folder has rights of its own, so it can be writable still.
  if [[ ${#mounts_inside[@]} -ne 1 || ${mounts_inside[0]} != "$(table_path "$work")" ]]; then
    fail 1 "$label NO, the mounts inside $home are not the run's folder alone: ${mounts_inside[*]:-none}"
  fi
  # A name already taken refuses the folder whether or not the home can be written.
  probe=$home/.mythori-check-probe.$$
  if [[ -e $probe || -L $probe ]]; then
    fail 1 "$label NOT PROVEN, $probe is already there"
  fi
  if mkdir -- "$probe" 2> /dev/null; then
    rmdir -- "$probe"
    fail 1 "$label NO, a folder was made in $home"
  fi
  echo "check-linux: $label yes"
}

# The three commands and the proof that the install is whole, inside the run's systemd scope
# and where the home folder cannot be written. HOME points into the run's folder here, so the
# real home folder and the run's folder come as arguments. The sandbox starts the steps in the
# run's folder, and the path below is relative to it.
run_steps() {
  local cgroup
  cgroup=$(< /proc/self/cgroup)
  cgroup=${cgroup#0::}
  if [[ $cgroup != */"$SCOPE" ]]; then
    fail 1 "the steps are not inside $SCOPE (cgroup $cgroup): their processes could not be told from others"
  fi
  prove_home_closed "$1" "$2"
  cd repo
  run_step npm ci
  prove_install_complete
  run_step npm run typecheck "${PACKAGES[@]}"
  run_step npm test "${PACKAGES[@]}"
}

# The kernel's list of the scope's processes: whatever the steps started, in any folder
# and under any name, stays in it.
scope_pids() {
  local cgroup=$1
  if [[ -n $cgroup ]]; then
    cat "/sys/fs/cgroup$cgroup/cgroup.procs" 2> /dev/null
  fi
}

# Prints "<pid> <command line>" for each process of the scope.
scope_processes() {
  local pid
  local -a args
  for pid in $(scope_pids "$1"); do
    args=()
    mapfile -d '' -t args 2> /dev/null < "/proc/$pid/cmdline" || continue
    echo "$pid ${args[*]}"
  done
}

wait_for_inactive_scope() {
  local tenths=$1
  local waited=0
  while ((waited < tenths)) && [[ $(scope_state) != inactive ]]; do
    sleep 0.1
    waited=$((waited + 1))
  done
}

stop_scope() {
  local cgroup=$1
  if [[ -n $cgroup ]]; then
    echo 1 > "/sys/fs/cgroup$cgroup/cgroup.kill"
  fi
  wait_for_inactive_scope "$STOP_WAIT_TENTHS"
}

prove_folder_removed() {
  if [[ -e $WORK ]]; then
    echo 'check-linux: folder removed: NO'
    return 1
  fi
  echo 'check-linux: folder removed: yes'
}

prove_no_processes() {
  local killed=$1
  local state unit_state
  state=$(scope_state)
  unit_state=$(install_unit_state)
  if [[ $state == inactive && $unit_state == inactive && -z $killed ]]; then
    echo 'check-linux: processes left by the run: none'
    return 0
  fi
  if [[ $state == inactive && $unit_state == inactive ]]; then
    print_each 'processes left by the run' "$killed"
    return 1
  fi
  echo "check-linux: processes left by the run: not proven" \
    "(systemctl said: $state for $SCOPE, $unit_state for $INSTALL_UNIT)"
  if [[ $state != inactive ]]; then
    print_each 'processes still running after the kill' "$(scope_processes "$(scope_cgroup)")"
  fi
  return 1
}

# A GitHub Actions runner kept in the home folder writes its own logs into the folder _diag
# of its folder at any time, so a change there, or of that folder itself, is not the run's. A
# file or a link named _diag is no such folder and is counted. Arguments: the path as find
# prints it and its type as find's %y gives it. The home is matched as bytes, from the start
# of the path; find adds no slash after a start that ends in one, so the home's own slash at
# its end is dropped before the one the pattern adds.
is_runner_log() {
  local LC_ALL=C
  [[ $1 =~ ^"${REAL_HOME%/}"/actions-runner-[^/]*/_diag/ ]] ||
    [[ $2 == d && $1 =~ ^"${REAL_HOME%/}"/actions-runner-[^/]*/_diag$ ]]
}

# Other programs install into two folders of the home folder at any time: the jobs of a GitHub
# Actions runner check out and install in the folder _work of the runner's folder, and bun
# keeps the packages it has installed in ~/.bun/install/cache. A change inside such a folder,
# or of the folder itself, is not the run's: its steps start no bun and write into no runner's
# folder. A file or a link of that name is no such folder and is counted. Arguments as for
# is_runner_log. On success it sets install_kind (work or cache) and install_root, the folder
# as find prints it.
is_install_folder() {
  local LC_ALL=C
  local kind
  if [[ $1 =~ ^("${REAL_HOME%/}"/actions-runner-[^/]*/_work)(/|$) ]]; then
    kind=work
  elif [[ $1 =~ ^("${REAL_HOME%/}/.bun/install/cache")(/|$) ]]; then
    kind=cache
  else
    return 1
  fi
  if [[ -z ${BASH_REMATCH[2]} && $2 != d ]]; then
    return 1
  fi
  install_kind=$kind
  install_root=${BASH_REMATCH[1]}
}

# bun installs a package by giving its cached files a second name (a hard link) in the
# project, under node_modules/.bun/<package>/. A link made or removed anywhere changes the
# record of the file under all its names, so an install in a runner's work folder shows as a
# change in every project of the home folder that holds the same package. True when the path
# lies in such a package folder.
in_bun_install() {
  local LC_ALL=C
  [[ $1 =~ /node_modules/\.bun/[^/]+/. ]]
}

# Sorts the records of the scan, one a line in $changed, into the caller's arrays: counted and
# runner_logs hold paths; work_counts, cache_counts and name_counts hold, for each folder, how
# many paths are not counted there. One install changes over a hundred thousand paths, so
# those are counted and not listed. The first pass takes the folders of installs and the
# runners' logs, and keeps the device and inode of each regular file of bun's cache. The second
# pass does not count a regular file in a package folder of an install by bun that is one of
# those cached files under another name and has no newer time of writing. That time is what
# the file says: a write that puts the old time back is not seen. A change of such a file's
# rights or owner touches the record alone, as a link does, so it is not counted either. A link
# made while find walks, after it passed the cached file, leaves the other name counted. For
# speed the folders are tried before the logs, because most records lie in them, and the locale
# is set once here.
sort_changes() {
  local LC_ALL=C
  local line flag type rest id path top_folder install_kind install_root
  local -a pending=()
  local -A cache_files=()
  # Split in memory, by line breaks alone and with no globbing, so a space, a tab or a `*` in
  # a name stays as it is, and no empty word comes out. A here-string of a list this long
  # would be a temporary file, and one that cannot be written would leave the paths unread.
  local -
  set -f
  local IFS=$'\n'
  for line in $changed; do
    type=${line:1:1}
    rest=${line:2}
    path=${rest#* }
    if is_install_folder "$path" "$type"; then
      if [[ $install_kind == work ]]; then
        work_counts[$install_root]=$((${work_counts[$install_root]:-0} + 1))
      else
        cache_counts[$install_root]=$((${cache_counts[$install_root]:-0} + 1))
        if [[ $type == f ]]; then
          id=${rest%% *}
          cache_files[$id]=1
        fi
      fi
    elif is_runner_log "$path" "$type"; then
      runner_logs+=("$path")
    else
      pending+=("$line")
    fi
  done
  for line in "${pending[@]}"; do
    flag=${line:0:1}
    type=${line:1:1}
    rest=${line:2}
    id=${rest%% *}
    path=${rest#* }
    if [[ $flag == r && $type == f && -n ${cache_files[$id]:-} ]] && in_bun_install "$path" &&
      [[ $path =~ ^"${REAL_HOME%/}"/[^/]* ]]; then
      top_folder=${BASH_REMATCH[0]}
      name_counts[$top_folder]=$((${name_counts[$top_folder]:-0} + 1))
    else
      counted+=("$path")
    fi
  done
}

prove_home_unchanged() {
  local names_after gone changed
  local -a counted=() runner_logs=()
  local -A work_counts=() cache_counts=() name_counts=()
  local names_status=0
  local scan_status=0
  local verdict=0
  # The cleanup goes on after a failed command, so the listing's status is read here: names
  # that could not all be read are not a home folder that kept its names.
  names_after=$(home_names) || names_status=$?
  gone=$(LC_ALL=C comm -23 <(echo "$home_names_before") <(echo "$names_after"))
  # -xdev: a filesystem mounted inside the home folder is not scanned. One path is one line: a
  # letter for what is newer than the start (w: the time of writing, r: the record alone), a
  # letter for its type, its device and inode, a space, the path. A line break inside a name is
  # shown as `?`, so one name cannot pass for several paths.
  changed=$(find "$REAL_HOME" -xdev -mindepth 1 -newerct "$start_time" \
    \( -newermt "$start_time" -printf 'w%y%D:%i %p\0' -o -printf 'r%y%D:%i %p\0' \) |
    tr '\n\0' '?\n') || scan_status=$?
  sort_changes
  if [[ $names_status -eq 0 && $scan_status -eq 0 && $names_after == "$home_names_before" &&
    ${#counted[@]} -eq 0 ]]; then
    if ((${#runner_logs[@]} + ${#work_counts[@]} + ${#cache_counts[@]} +
      ${#name_counts[@]} == 0)); then
      echo 'check-linux: home folder unchanged: yes'
      return 0
    fi
    echo 'check-linux: home folder unchanged: yes, apart from the folders of GitHub Actions' \
      'runners and of installs by bun, which are not counted'
  else
    verdict=1
    echo 'check-linux: home folder unchanged: NO'
    if [[ $names_status -ne 0 ]]; then
      echo "check-linux: could not list the home folder (exit $names_status)"
    fi
    if [[ $scan_status -ne 0 ]]; then
      echo "check-linux: the scan of the home folder failed (find exit $scan_status)"
    fi
    # A name that a failed listing did not print is not known to be gone.
    if [[ $names_status -eq 0 ]]; then
      print_each 'gone from the home folder' "$gone"
    fi
    print_paths 'changed in the home folder' "${counted[@]}"
  fi
  print_paths 'not counted, a runner writes its own logs in ~/actions-runner-*/_diag' \
    "${runner_logs[@]}"
  print_counts "not counted, a runner's jobs write in its work folder ~/actions-runner-*/_work" \
    work_counts
  print_counts 'not counted, bun keeps its packages in ~/.bun/install/cache' cache_counts
  print_counts "not counted, another name under node_modules/.bun of a file in bun's cache, with no newer time of writing" \
    name_counts
  return "$verdict"
}

clean_up() {
  local status=$1
  local cgroup
  local found=''
  local is_clean=yes
  # The cleanup runs to its end: a failed step or a second signal must not leave the folder.
  set +e
  trap '' HUP INT TERM
  cd /
  # Still set only when a signal ended the wait: the child is not reaped, so its pid is
  # nobody else's, and it ends here whether it is still systemd-run or already the steps.
  if [[ -n $steps_pid ]]; then
    kill -KILL "$steps_pid" 2> /dev/null
    wait "$steps_pid" 2> /dev/null
  fi
  # Processes that are just ending are not leftovers.
  wait_for_inactive_scope "$SETTLE_TENTHS"
  if [[ $(scope_state) != inactive ]]; then
    cgroup=$(scope_cgroup)
    found=$(scope_processes "$cgroup")
    print_each 'stopping a process left by the run' "$found"
    stop_scope "$cgroup"
  fi
  if [[ $(install_unit_state) != inactive ]]; then
    echo "check-linux: stopping the install step $INSTALL_UNIT"
    sudo -n systemctl stop "$INSTALL_UNIT" < /dev/null
    if [[ -n $found ]]; then
      found+=$'\n'
    fi
    found+="the install step $INSTALL_UNIT"
  fi
  if [[ -n $packages_before_install ]]; then
    echo 'check-linux: the install did not finish; what it changed so far:'
    report_distribution_changes
  fi
  rm -rf "$WORK"
  prove_folder_removed || is_clean=no
  prove_no_processes "$found" || is_clean=no
  prove_home_unchanged || is_clean=no
  if [[ $status -eq 0 && $is_clean == yes ]]; then
    echo 'check-linux: result: passed'
    exit 0
  fi
  echo 'check-linux: result: failed'
  if [[ $status -eq 2 && $is_clean == yes ]]; then
    exit 2
  fi
  exit 1
}

main() {
  local signal
  local status=0
  if [[ -t 0 ]]; then
    fail 2 'standard input is a terminal: start the check with npm run check:linux'
  fi
  refuse_live_scope
  start_time="@$(date +%s.%N)"
  home_names_before=$(home_names) || fail 2 "could not list the home folder $REAL_HOME"
  if ! mkdir "$WORK"; then
    fail 2 "$WORK exists: another run is going, or one was killed." \
      "If no run is going, remove it: wsl.exe -d ${WSL_DISTRO_NAME:-<distribution>} -- rm -rf $WORK"
  fi
  # Set only after this run made the folder, so it never removes another run's folder.
  trap 'clean_up $?' EXIT
  for signal in HUP INT TERM; do
    trap "fail 1 'interrupted by $signal'" "$signal"
  done
  cd "$WORK"
  # Tried once before anything is installed: where the steps could not run closed off, the run
  # ends without a change to the distribution.
  bash "$SCRIPT" sandbox "$REAL_HOME" "$WORK" bash "$SCRIPT" prove "$REAL_HOME" "$WORK" \
    < /dev/null > /dev/null ||
    fail 2 'the run cannot close the home folder to its steps here; the reason is above.' \
      'It needs user and mount namespaces that an ordinary user may make, and a home folder' \
      'with nothing mounted inside it'
  ensure_node
  ensure_postgres
  mkdir "$WORK/home" "$WORK/tmp"
  export HOME="$WORK/home" TMPDIR="$WORK/tmp"
  copy_commit
  # In the background: during `wait` bash handles a trapped signal at once, while a
  # foreground command would hold it until the command ends.
  systemd-run --user --scope --quiet --collect --unit="$SCOPE" -- \
    bash "$SCRIPT" sandbox "$REAL_HOME" "$WORK" \
    bash "$SCRIPT" steps "$REAL_HOME" "$WORK" < /dev/null &
  steps_pid=$!
  wait "$steps_pid" || status=$?
  steps_pid=''
  if [[ $status -ne 0 ]]; then
    fail 1 "the steps ended with exit $status"
  fi
}

# When its test sources it, the script only defines its functions and starts nothing.
if [[ ${BASH_SOURCE[0]} != "$0" ]]; then
  return 0
fi
# The run starts this script again with one of the four words: `sandbox` to close the home
# folder to a command, `mounts` for the part of that inside the first namespace, `prove` to try
# the closed home folder once, `steps` to run the three commands. The run and the script's test
# pass them, nobody else. Nothing stands after the `case`, so no mode runs on into another.
case ${1:-} in
  sandbox) enter_sandbox "${@:2}" ;;
  mounts) close_home "${@:2}" ;;
  prove) prove_home_closed "${@:2}" ;;
  steps) run_steps "${@:2}" ;;
  *) main ;;
esac
