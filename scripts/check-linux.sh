#!/usr/bin/env bash
# Runs the typecheck and the tests of the backend packages on Linux, for one commit.
# `npm run check:linux` pipes `git archive HEAD` into this script inside WSL. Everything
# the run makes lies in one folder of the home folder; it is removed at the end, and the
# script proves that nothing else in the home folder changed and no process is left.
set -euo pipefail

readonly NODE_VERSION=24.21.0
readonly NODE_SHA256=fd8e59d5a511510f6a298afb548f18c7d2b1be404d8b4a27d94fbe49f56cb2d6
readonly NODE_ROOT=/opt/mythori
readonly NODE_BIN=$NODE_ROOT/node-v$NODE_VERSION-linux-x64/bin
# The same major version as the PostgreSQL the program carries on Windows.
readonly POSTGRES_MAJOR=18
readonly POSTGRES_BIN=/usr/lib/postgresql/$POSTGRES_MAJOR/bin
readonly REAL_HOME=$HOME
readonly WORK=$REAL_HOME/mythori-check
readonly SCOPE=mythori-check.scope
SCRIPT=$(realpath "${BASH_SOURCE[0]}")
readonly SCRIPT
readonly SETTLE_TENTHS=20
readonly STOP_WAIT_TENTHS=50
readonly PACKAGES=(-w @mythori/shared -w @mythori/data -w @mythori/machine -w @mythori/backend -w @mythori/lint)

start_time=''
home_names_before=''
steps_pid=''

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

# Only the programs: the tests start their own server, so no cluster is made and no
# service runs.
install_postgres() {
  local clusters
  local cluster_config=/etc/postgresql-common/createcluster.conf
  local pgdg_setup=/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
  echo "check-linux: installing PostgreSQL $POSTGRES_MAJOR from apt.postgresql.org"
  sudo -n apt-get update < /dev/null || fail 1 'sudo -n apt-get update failed'
  sudo -n apt-get install -y --no-install-recommends postgresql-common < /dev/null ||
    fail 1 'sudo -n apt-get install postgresql-common failed'
  sudo -n sh -c "echo 'create_main_cluster = false' >> $cluster_config" < /dev/null ||
    fail 1 "sudo -n sh failed: could not append create_main_cluster = false to $cluster_config"
  sudo -n "$pgdg_setup" -y < /dev/null || fail 1 "sudo -n $pgdg_setup -y failed"
  sudo -n apt-get install -y --no-install-recommends "postgresql-$POSTGRES_MAJOR" < /dev/null ||
    fail 1 "sudo -n apt-get install postgresql-$POSTGRES_MAJOR failed"
  clusters=$(pg_lsclusters -h < /dev/null) || fail 1 'pg_lsclusters -h failed'
  if [[ -n $clusters ]]; then
    print_each 'a cluster was created' "$clusters"
    fail 1 'the install created a cluster; remove it with: sudo pg_dropcluster --stop <version> <name>'
  fi
  echo "check-linux: installed PostgreSQL $POSTGRES_MAJOR into $POSTGRES_BIN (it stays)"
}

ensure_postgres() {
  local program
  if [[ ! -x $POSTGRES_BIN/postgres ]]; then
    install_postgres
  fi
  for program in initdb postgres pg_ctl; do
    if [[ ! -x $POSTGRES_BIN/$program ]]; then
      fail 1 "$POSTGRES_BIN/$program is missing or not executable"
    fi
  done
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

# The three commands, inside the run's systemd scope. HOME already points into the run's
# folder here, so $WORK is not that folder: the run starts the steps in it, and the path
# below is relative to it.
run_steps() {
  local cgroup
  cgroup=$(< /proc/self/cgroup)
  cgroup=${cgroup#0::}
  if [[ $cgroup != */"$SCOPE" ]]; then
    fail 1 "the steps are not inside $SCOPE (cgroup $cgroup): their processes could not be told from others"
  fi
  cd repo
  run_step npm ci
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
  local state
  state=$(scope_state)
  if [[ $state == inactive && -z $killed ]]; then
    echo 'check-linux: processes left by the run: none'
    return 0
  fi
  if [[ $state == inactive ]]; then
    print_each 'processes left by the run' "$killed"
    return 1
  fi
  echo "check-linux: processes left by the run: not proven (systemctl said: $state)"
  print_each 'processes still running after the kill' "$(scope_processes "$(scope_cgroup)")"
  return 1
}

prove_home_unchanged() {
  local names_after gone changed
  local scan_status=0
  names_after=$(home_names)
  gone=$(LC_ALL=C comm -23 <(echo "$home_names_before") <(echo "$names_after"))
  # -xdev: a filesystem mounted inside the home folder is not scanned.
  changed=$(find "$REAL_HOME" -xdev -mindepth 1 -newerct "$start_time") || scan_status=$?
  if [[ $scan_status -eq 0 && $names_after == "$home_names_before" && -z $changed ]]; then
    echo 'check-linux: home folder unchanged: yes'
    return 0
  fi
  echo 'check-linux: home folder unchanged: NO'
  if [[ $scan_status -ne 0 ]]; then
    echo "check-linux: the scan of the home folder failed (find exit $scan_status)"
  fi
  print_each 'gone from the home folder' "$gone"
  print_each 'changed in the home folder' "$changed"
  return 1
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
  ensure_node
  ensure_postgres
  mkdir "$WORK/home" "$WORK/tmp"
  export HOME="$WORK/home" TMPDIR="$WORK/tmp"
  copy_commit
  # In the background: during `wait` bash handles a trapped signal at once, while a
  # foreground command would hold it until the command ends.
  systemd-run --user --scope --quiet --collect --unit="$SCOPE" -- bash "$SCRIPT" steps < /dev/null &
  steps_pid=$!
  wait "$steps_pid" || status=$?
  steps_pid=''
  if [[ $status -ne 0 ]]; then
    fail 1 "the steps ended with exit $status"
  fi
}

# The run starts this script again inside its systemd scope with the one argument
# `steps`, to run the three commands there; nobody else passes it.
if [[ $# -eq 1 && $1 == steps ]]; then
  run_steps
else
  main
fi
