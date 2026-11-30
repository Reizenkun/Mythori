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
readonly REAL_HOME=$HOME
readonly WORK=$REAL_HOME/mythori-check
readonly STOP_WAIT_TENTHS=50
readonly PACKAGES=(-w @mythori/shared -w @mythori/data -w @mythori/machine -w @mythori/backend -w @mythori/lint)

start_time=''
home_names_before=''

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

copy_commit() {
  local commit
  cat > "$WORK/repo.tar"
  commit=$(git get-tar-commit-id < "$WORK/repo.tar") || commit=''
  if [[ -z $commit ]]; then
    fail 2 'the input is not a git archive: start the check with npm run check:linux'
  fi
  echo "check-linux: commit $commit; uncommitted changes are not part of this run"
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

# Prints "<pid> <command line>" for each process whose folder, program or command line
# lies in the run's folder. The match is bash's own: an external grep given the path
# would find itself.
run_processes() {
  local entry pid cwd exe cmdline
  local -a args
  for entry in /proc/[0-9]*; do
    pid=${entry#/proc/}
    if [[ $pid == "$$" || $pid == "$BASHPID" ]]; then
      continue
    fi
    cwd=$(readlink "$entry/cwd" 2> /dev/null) || cwd=''
    exe=$(readlink "$entry/exe" 2> /dev/null) || exe=''
    args=()
    mapfile -d '' -t args 2> /dev/null < "$entry/cmdline" || true
    cmdline=${args[*]}
    if [[ $cwd == *"$WORK"* || $exe == *"$WORK"* || $cmdline == *"$WORK"* ]]; then
      echo "$pid $cmdline"
    fi
  done
}

stop_processes() {
  local found=$1
  local line
  local waited=0
  local -a pids=()
  print_each 'stopping a process left by the run' "$found"
  while IFS= read -r line; do
    pids+=("${line%% *}")
  done <<< "$found"
  kill -TERM "${pids[@]}" 2> /dev/null
  while ((waited < STOP_WAIT_TENTHS)) && kill -0 "${pids[@]}" 2> /dev/null; do
    sleep 0.1
    waited=$((waited + 1))
  done
  kill -KILL "${pids[@]}" 2> /dev/null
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
  local still_running
  still_running=$(run_processes)
  if [[ -z $killed && -z $still_running ]]; then
    echo 'check-linux: processes left by the run: none'
    return 0
  fi
  print_each 'processes left by the run' "$killed"
  print_each 'processes still running after the kill' "$still_running"
  return 1
}

prove_home_unchanged() {
  local names_after gone changed
  names_after=$(home_names)
  gone=$(LC_ALL=C comm -23 <(echo "$home_names_before") <(echo "$names_after"))
  changed=$(find "$REAL_HOME" -xdev -mindepth 1 -newerct "$start_time" 2> /dev/null)
  if [[ $names_after == "$home_names_before" && -z $changed ]]; then
    echo 'check-linux: home folder unchanged: yes'
    return 0
  fi
  echo 'check-linux: home folder unchanged: NO'
  print_each 'gone from the home folder' "$gone"
  print_each 'changed in the home folder' "$changed"
  return 1
}

clean_up() {
  local status=$1
  local found
  local is_clean=yes
  # The cleanup runs to its end: a failed step or a second signal must not leave the folder.
  set +e
  trap '' HUP INT TERM
  cd /
  found=$(run_processes)
  if [[ -n $found ]]; then
    stop_processes "$found"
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
  if [[ -t 0 ]]; then
    fail 2 'standard input is a terminal: start the check with npm run check:linux'
  fi
  if ! mkdir "$WORK"; then
    fail 2 "$WORK exists: another run is going, or one was killed." \
      "If no run is going, remove it: wsl.exe -d ${WSL_DISTRO_NAME:-<distribution>} -- rm -rf $WORK"
  fi
  start_time="@$(date +%s.%N)"
  home_names_before=$(home_names)
  # Set only after this run made the folder, so it never removes another run's folder.
  trap 'clean_up $?' EXIT
  trap 'exit 1' HUP INT TERM
  cd "$WORK"
  ensure_node
  mkdir "$WORK/home" "$WORK/tmp"
  export HOME="$WORK/home" TMPDIR="$WORK/tmp"
  copy_commit
  cd "$WORK/repo"
  run_step npm ci
  run_step npm run typecheck "${PACKAGES[@]}"
  run_step npm test "${PACKAGES[@]}"
}

main "$@"
