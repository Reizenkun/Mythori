#!/usr/bin/env bash
# Tries the Linux check's scan of the home folder on fake home folders under /tmp. Each row
# sources the check's script in a subshell whose HOME is a new folder, makes the row's files,
# takes the start as the check does, changes some of them and reads the scan's verdict.
# Everything it writes lies in one folder under /tmp, removed at the end. Run it in WSL, from
# the repository root:
#   wsl.exe -d Ubuntu-24.04 -- bash scripts/test/check-linux.test.sh
set -euo pipefail

# How long a row waits for a new file to read as newer than its start time.
readonly CLOCK_WAIT_SECONDS=10
script=$(realpath -- "$(dirname -- "${BASH_SOURCE[0]}")/../check-linux.sh")
readonly script

if [[ $EUID -eq 0 ]]; then
  echo 'check-linux test: refused: root reads a folder whose rights forbid it, so the row' \
    'of a failed scan cannot hold; run the test as another user' >&2
  exit 2
fi
home_real=$(realpath -- "$HOME")
tmp_base=$(realpath -- /tmp)
if [[ $tmp_base/ == "${home_real%/}"/* ]]; then
  echo "check-linux test: refused: $tmp_base lies in the home folder $home_real, so a real" \
    "check running meanwhile would count this test's files" >&2
  exit 2
fi

# The test's folder is the one mktemp made for this run: its random name is held here, and
# nothing is removed by a fixed name.
root=''
remove_root() {
  if [[ -n $root && -d $root ]]; then
    # The rows of a failed scan leave a folder without rights.
    chmod -R u+rwx -- "$root" 2> /dev/null || true
    rm -rf -- "$root"
  fi
}
trap remove_root EXIT
# A bare exit in a signal's trap would end with status 0, as if the test had passed.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
root=$(mktemp -d -- "$tmp_base/mythori-check-linux-test.XXXXXX")

readonly line_yes='check-linux: home folder unchanged: yes'
readonly line_apart='check-linux: home folder unchanged: yes, apart from the logs of GitHub Actions runners, which are not counted'
readonly line_no='check-linux: home folder unchanged: NO'
readonly line_scan_failed='check-linux: the scan of the home folder failed (find exit 1)'
readonly label_changed='check-linux: changed in the home folder'
readonly label_gone='check-linux: gone from the home folder'
readonly label_not_counted='check-linux: not counted, a runner writes its own logs in ~/actions-runner-*/_diag'

failed_rows=0
case_count=0
case_name=''
case_dir=''
case_home=''
case_ran=0

print_indented() {
  local line
  for line in "$@"; do
    printf '    %s\n' "$line"
  done
}

# Prints its arguments as lines sorted by bytes; nothing for none.
sorted_lines() {
  if (($# > 0)); then
    printf '%s\n' "$@" | LC_ALL=C sort
  fi
}

# One string row: whether is_runner_log skips the path of the type given, as find's %y prints
# it (a file unless the row says otherwise), when the home folder is the one given. It makes
# no file, so the home folder need not exist.
match_case() {
  local home=$1
  local path=$2
  local expected=$3
  local type=${4:-f}
  local row got status
  local -a got_lines=()
  row="is_runner_log $(printf '%q' "$path") $type in the home folder $(printf '%q' "$home"): $expected"
  set +e
  got=$(
    exec 2>&1
    HOME=$home
    source "$script"
    if [[ $REAL_HOME != "$home" || $HOME != "$home" ]]; then
      echo "the script did not take the fake home: REAL_HOME is $REAL_HOME, HOME is $HOME"
      exit 3
    fi
    if ! declare -F is_runner_log > /dev/null; then
      echo 'is_runner_log is not defined'
      exit 3
    fi
    # The run's cleanup calls it with HOME in the run's folder, not in the home it scans.
    HOME=$home/elsewhere
    rc=0
    is_runner_log "$path" "$type" || rc=$?
    if [[ $rc -eq 0 ]]; then
      echo skip
    elif [[ $rc -eq 1 ]]; then
      echo count
    else
      echo "is_runner_log exited $rc"
      exit 3
    fi
  )
  status=$?
  set -e
  if [[ $status -eq 0 && $got == "$expected" ]]; then
    echo "ok: $row"
    return
  fi
  failed_rows=$((failed_rows + 1))
  echo "FAILED: $row"
  echo "  expected: $expected"
  echo "  got (exit $status):"
  mapfile -t got_lines <<< "$got"
  print_indented "${got_lines[@]}"
}

# A file's change time comes from the kernel's coarse clock, which lags `date`: a file
# written just after the start can read as older than the start. The row's change waits
# until a new file outside the fake home reads as newer, instead of sleeping for a guess.
wait_for_clock() {
  local probe=$case_dir/clock-probe
  local deadline=$((SECONDS + CLOCK_WAIT_SECONDS))
  while true; do
    touch -- "$probe"
    if [[ -n $(find "$probe" -newerct "$start_time") ]]; then
      return 0
    fi
    if ((SECONDS >= deadline)); then
      echo "a new file never read as newer than the start time ($CLOCK_WAIT_SECONDS s)" >&2
      return 1
    fi
    sleep 0.01
  done
}

# What every file row starts with: the logs of two runners and a file of other work.
make_common_files() {
  mkdir -p "$case_home/actions-runner-one/_diag" "$case_home/actions-runner-two/_diag" \
    "$case_home/work"
  echo one > "$case_home/actions-runner-one/_diag/Runner_1.log"
  echo two > "$case_home/actions-runner-two/_diag/Runner_2.log"
  echo old > "$case_home/work/old.txt"
}

# One file row. In a subshell whose HOME is a new folder, written with the row's tail if it
# has one: source the script, make what every row starts with and what this row adds, take
# the start as `main` does, move HOME and TMPDIR into a run's folder that no longer exists, as
# they are when the cleanup scans, wait until the clock has passed the start, make the row's
# change and run the scan, the script's own unless the row names another. The scan's output
# and status go to files `expect` reads, its errors to a file shown when the row fails, all
# outside the home.
run_case() {
  local before=$2
  local change=$3
  local scan=${4:-prove_home_unchanged}
  local home_tail=${5:-}
  case_name=$1
  case_count=$((case_count + 1))
  case_dir=$root/case-$case_count
  case_home=$case_dir/home
  mkdir -- "$case_dir" "$case_home"
  # Not `( ... ) || case_ran=$?`: on the left of `||` the subshell would ignore the errexit
  # the script sets, and a failed step of the row would go on.
  set +e
  (
    HOME=$case_home$home_tail
    # The pipefail in effect in the row is then the one the script sets itself.
    set +o pipefail
    source "$script"
    if [[ $REAL_HOME != "$case_home$home_tail" || $HOME != "$case_home$home_tail" ]]; then
      echo "the script did not take the fake home: REAL_HOME is $REAL_HOME, HOME is $HOME" >&2
      exit 1
    fi
    make_common_files
    "$before"
    start_time="@$(date +%s.%N)"
    home_names_before=$(home_names)
    export HOME="$case_dir/run/home" TMPDIR="$case_dir/run/tmp"
    wait_for_clock
    "$change"
    status=0
    "$scan" > "$case_dir/out" || status=$?
    echo "$status" > "$case_dir/status"
  ) 2> "$case_dir/err"
  case_ran=$?
  set -e
}

# Compares the last file row's result: its status, its first line exactly, and the other
# lines whole, trailing spaces kept, after sorting both sides, because find lists a folder in
# the folder's own order.
expect() {
  local status=$1
  local verdict=$2
  shift 2
  local got_status=''
  local -a got=() errors=()
  if [[ -f $case_dir/out ]]; then
    mapfile -t got < "$case_dir/out"
  fi
  if [[ -f $case_dir/status ]]; then
    got_status=$(< "$case_dir/status")
  fi
  if [[ $case_ran -eq 0 && $got_status == "$status" && ${#got[@]} -eq $(($# + 1)) &&
    ${got[0]-} == "$verdict" && $(sorted_lines "${got[@]:1}") == "$(sorted_lines "$@")" ]]; then
    echo "ok: $case_name"
    return
  fi
  failed_rows=$((failed_rows + 1))
  echo "FAILED: $case_name"
  echo "  expected: exit $status"
  print_indented "$verdict" "$@"
  if [[ $case_ran -ne 0 ]]; then
    echo "  got: the row stopped before its verdict (exit $case_ran)"
  else
    echo "  got: exit $got_status"
  fi
  print_indented "${got[@]}"
  if [[ -s $case_dir/err ]]; then
    mapfile -t errors < "$case_dir/err"
    echo '  errors:'
    print_indented "${errors[@]}"
  fi
}

# The scan with no room for a file of any size: a list it kept in a temporary file would be
# lost. The limit lies on the scan alone; cat, started outside it, writes the row's output.
# The scan's errors join its output, so an error line of bash fails the row.
scan_without_temp_files() {
  (
    trap '' XFSZ
    ulimit -f 0
    prove_home_unchanged 2>&1
  ) | cat
  return "${PIPESTATUS[0]}"
}

# The many files' row: 700 names of 108 bytes make a list of changed paths longer than a pipe
# holds (65,536 bytes), so a here-string of it would be a temporary file.
readonly many_files=700
readonly many_name_format='changed-%0100d'

# What the file rows add before the start and change after it. Each change only appends to,
# creates, removes or changes the rights or times of the files its row names; their folders
# exist before the start.
nothing() {
  :
}

create_new_file() {
  echo new > "$case_home/work/new.txt"
}

append_old_file() {
  echo more >> "$case_home/work/old.txt"
}

change_old_file_rights() {
  chmod 600 "$case_home/work/old.txt"
}

create_many_files() {
  local number name
  for ((number = 1; number <= many_files; number++)); do
    printf -v name "$many_name_format" "$number"
    echo new > "$case_home/work/$name"
  done
}

make_gone_file() {
  echo gone > "$case_home/gone.txt"
}

remove_gone_file() {
  rm "$case_home/gone.txt"
}

make_closed_folder() {
  mkdir "$case_home/closed"
  chmod 000 "$case_home/closed"
}

append_log_one() {
  echo more >> "$case_home/actions-runner-one/_diag/Runner_1.log"
}

make_old_logs() {
  mkdir "$case_home/actions-runner-one/_diag/pages"
  echo old > "$case_home/actions-runner-one/_diag/Old.log"
}

make_and_remove_logs() {
  echo three > "$case_home/actions-runner-one/_diag/Runner_3.log"
  echo page > "$case_home/actions-runner-one/_diag/pages/p.log"
  rm "$case_home/actions-runner-one/_diag/Old.log"
}

append_both_logs() {
  echo more >> "$case_home/actions-runner-one/_diag/Runner_1.log"
  echo more >> "$case_home/actions-runner-two/_diag/Runner_2.log"
}

append_log_and_old_file() {
  echo more >> "$case_home/actions-runner-one/_diag/Runner_1.log"
  echo more >> "$case_home/work/old.txt"
}

make_runner_file() {
  echo runner > "$case_home/actions-runner-one/.runner"
}

append_runner_file() {
  echo more >> "$case_home/actions-runner-one/.runner"
}

# In two more runners' folders, a file and a link named _diag in place of the log folder.
make_diag_file_and_link() {
  mkdir "$case_home/actions-runner-three" "$case_home/actions-runner-four"
  echo three > "$case_home/actions-runner-three/_diag"
  ln -s ../work "$case_home/actions-runner-four/_diag"
}

change_diag_file_and_link() {
  echo more >> "$case_home/actions-runner-three/_diag"
  touch -h "$case_home/actions-runner-four/_diag"
}

# A folder whose name ends in a line break, holding a copy of the fake home's path down to a
# runner's log folder: split by lines, its file would read as two paths of a runner's logs.
make_line_break_name() {
  local folder=$case_home/actions-runner-one/_diag$'\n'$case_home/actions-runner-one/_diag
  mkdir -p "$folder"
  echo leaf > "$folder/leaf"
}

append_line_break_leaf() {
  echo more >> "$case_home/actions-runner-one/_diag"$'\n'"$case_home/actions-runner-one/_diag/leaf"
}

make_edge_names() {
  echo space > "$case_home/actions-runner-one/_diag "
  echo backslash > "$case_home/actions-runner-one/\\_diag"
}

append_edge_names() {
  echo more >> "$case_home/actions-runner-one/_diag "
  echo more >> "$case_home/actions-runner-one/\\_diag"
}

match_case /home/u /home/u/actions-runner-a/_diag skip d
match_case /home/u /home/u/actions-runner-a/_diag count f
match_case /home/u /home/u/actions-runner-a/_diag count l
match_case /home/u /home/u/actions-runner-a/_diag/Runner_1.log skip
match_case /home/u /home/u/actions-runner-a/_diag/pages/p.log skip
match_case /home/u /home/u/actions-runner-/_diag/x skip
match_case /home/u '/home/u/actions-runner-a b.c+d/_diag/x' skip
match_case /home/u '/home/u/actions-runner-'$'\xff\xfe''/_diag/x' skip
match_case /home/u '/home/u/actions-runner-a/_diag/a?b' skip
match_case /home/u /home/u/actions-runner-a count
match_case /home/u /home/u/actions-runner-a/.runner count
match_case /home/u /home/u/actions-runner-a/_work/x count
match_case /home/u /home/u/actions-runner-a/_diagnostics/x count
match_case /home/u /home/u/actions-runner-a/_diag2 count
match_case /home/u /home/u/actions-runner-a/_diag.bak/x count
match_case /home/u /home/u/actions-runner-a/x_diag/y count
match_case /home/u /home/u/actions-runner-a/sub/_diag/x count
match_case /home/u /home/u/actions-runner/_diag/x count
match_case /home/u /home/u/x-actions-runner-a/_diag/x count
match_case /home/u /home/u/dir/actions-runner-a/_diag/x count
match_case /home/u /home/u/dir/home/u/actions-runner-a/_diag/x count
match_case /home/u /home/u/Actions-Runner-a/_diag/x count
match_case /home/u /home/u/actions-runner-a/_DIAG/x count
match_case /home/u '/home/u/actions-runner-a/_diag ' count
match_case /home/u '/home/u/actions-runner-a/_diag'$'\t' count
match_case /home/u '/home/u/actions-runner-a/\_diag' count
match_case /home/u '/home/u/actions-runner-a/_diag\' count
match_case /home/u '/home/u/actions-runner-a/_diag?/home/u/actions-runner-b/_diag/x' count
match_case '/home/u(1).x+[y]' '/home/u(1).x+[y]/actions-runner-a/_diag/x' skip
match_case '/home/u v' '/home/u v/actions-runner-a/_diag/x' skip
match_case /home/u.x /home/uZx/actions-runner-a/_diag/x count
match_case '/home/u*' /home/uuu/actions-runner-a/_diag/x count
# Homes that end in a slash, with the paths as find prints them under such a start.
match_case /home/u/ /home/u/actions-runner-a/_diag/x skip
match_case /home/u// /home/u//actions-runner-a/_diag/x skip
match_case / /actions-runner-a/_diag/x skip

run_case 'nothing changes' nothing nothing
expect 0 "$line_yes"

run_case 'a new file' nothing create_new_file
expect 1 "$line_no" "$label_changed: $case_home/work" "$label_changed: $case_home/work/new.txt"

run_case 'an old file written' nothing append_old_file
expect 1 "$line_no" "$label_changed: $case_home/work/old.txt"

run_case "an old file's rights changed" nothing change_old_file_rights
expect 1 "$line_no" "$label_changed: $case_home/work/old.txt"

run_case 'a name gone' make_gone_file remove_gone_file
expect 1 "$line_no" "$label_gone: gone.txt"

run_case 'a folder the scan cannot read' make_closed_folder nothing
expect 1 "$line_no" "$line_scan_failed"

run_case "a runner's log written" nothing append_log_one
expect 0 "$line_apart" "$label_not_counted: $case_home/actions-runner-one/_diag/Runner_1.log"

run_case 'a log made, one removed, one deeper' make_old_logs make_and_remove_logs
expect 0 "$line_apart" \
  "$label_not_counted: $case_home/actions-runner-one/_diag" \
  "$label_not_counted: $case_home/actions-runner-one/_diag/Runner_3.log" \
  "$label_not_counted: $case_home/actions-runner-one/_diag/pages" \
  "$label_not_counted: $case_home/actions-runner-one/_diag/pages/p.log"

run_case 'two runners' nothing append_both_logs
expect 0 "$line_apart" \
  "$label_not_counted: $case_home/actions-runner-one/_diag/Runner_1.log" \
  "$label_not_counted: $case_home/actions-runner-two/_diag/Runner_2.log"

run_case 'a log and something else' nothing append_log_and_old_file
expect 1 "$line_no" \
  "$label_changed: $case_home/work/old.txt" \
  "$label_not_counted: $case_home/actions-runner-one/_diag/Runner_1.log"

run_case "a file directly in the runner's folder" make_runner_file append_runner_file
expect 1 "$line_no" "$label_changed: $case_home/actions-runner-one/.runner"

run_case 'a line break in a name' make_line_break_name append_line_break_leaf
expect 1 "$line_no" \
  "$label_changed: $case_home/actions-runner-one/_diag?$case_home/actions-runner-one/_diag/leaf"

run_case "a space or a backslash at a name's edge" make_edge_names append_edge_names
expect 1 "$line_no" \
  "$label_changed: $case_home/actions-runner-one/_diag " \
  "$label_changed: $case_home/actions-runner-one/\\_diag"

run_case "a file and a link named _diag in a runner's folder" make_diag_file_and_link \
  change_diag_file_and_link
expect 1 "$line_no" \
  "$label_changed: $case_home/actions-runner-three/_diag" \
  "$label_changed: $case_home/actions-runner-four/_diag"

run_case 'the home written with a slash at its end' nothing append_log_one prove_home_unchanged /
expect 0 "$line_apart" "$label_not_counted: $case_home/actions-runner-one/_diag/Runner_1.log"

run_case 'a failed scan beside a log' make_closed_folder append_log_one
expect 1 "$line_no" "$line_scan_failed" \
  "$label_not_counted: $case_home/actions-runner-one/_diag/Runner_1.log"

run_case 'many changed paths and no room for a temporary file' nothing create_many_files \
  scan_without_temp_files
many_lines=("$label_changed: $case_home/work")
for ((number = 1; number <= many_files; number++)); do
  printf -v name "$many_name_format" "$number"
  many_lines+=("$label_changed: $case_home/work/$name")
done
expect 1 "$line_no" "${many_lines[@]}"

if ((failed_rows > 0)); then
  echo "check-linux test: FAILED ($failed_rows rows)"
  exit 1
fi
echo 'check-linux test: passed'
