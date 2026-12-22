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
readonly line_apart='check-linux: home folder unchanged: yes, apart from the folders of GitHub Actions runners and of installs by bun, which are not counted'
readonly line_no='check-linux: home folder unchanged: NO'
readonly line_scan_failed='check-linux: the scan of the home folder failed (find exit 1)'
readonly line_listing_failed='check-linux: could not list the home folder (exit 1)'
readonly label_changed='check-linux: changed in the home folder'
readonly label_gone='check-linux: gone from the home folder'
readonly label_not_counted='check-linux: not counted, a runner writes its own logs in ~/actions-runner-*/_diag'
readonly label_work="check-linux: not counted, a runner's jobs write in its work folder ~/actions-runner-*/_work"
readonly label_cache='check-linux: not counted, bun keeps its packages in ~/.bun/install/cache'
readonly label_names="check-linux: not counted, another name under node_modules/.bun of a file in bun's cache, with no newer time of writing"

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

# In the subshell of a string row: sources the script with the home folder given, then moves
# HOME away, because the run's cleanup scans with HOME in the run's folder, not in the home.
source_with_home() {
  HOME=$1
  source "$script"
  if [[ $REAL_HOME != "$1" || $HOME != "$1" ]]; then
    echo "the script did not take the fake home: REAL_HOME is $REAL_HOME, HOME is $HOME"
    exit 3
  fi
  HOME=$1/elsewhere
}

# Tells a string row's result: its subshell's exit status and what it printed, beside what is
# expected.
judge() {
  local row=$1
  local expected=$2
  local status=$3
  local got=$4
  local -a expected_lines=() got_lines=()
  if [[ $status -eq 0 && $got == "$expected" ]]; then
    echo "ok: $row"
    return
  fi
  failed_rows=$((failed_rows + 1))
  mapfile -t expected_lines <<< "$expected"
  mapfile -t got_lines <<< "$got"
  echo "FAILED: $row"
  echo '  expected:'
  print_indented "${expected_lines[@]}"
  echo "  got (exit $status):"
  print_indented "${got_lines[@]}"
}

# One string row: whether the script's function named skips the path of the type given, as
# find's %y prints it (a file unless the row says otherwise), when the home folder is the one
# given. What is_install_folder sets is part of the answer. It makes no file, so the home
# folder need not exist.
rule_case() {
  local rule=$1
  local home=$2
  local path=$3
  local expected=$4
  local type=${5:-f}
  local row got status
  row="$rule $(printf '%q' "$path") $type in the home folder $(printf '%q' "$home"): $expected"
  set +e
  got=$(
    exec 2>&1
    source_with_home "$home"
    if ! declare -F "$rule" > /dev/null; then
      echo "$rule is not defined"
      exit 3
    fi
    rc=0
    "$rule" "$path" "$type" || rc=$?
    if [[ $rc -eq 0 ]]; then
      echo "skip${install_kind:+ $install_kind $install_root}"
    elif [[ $rc -eq 1 ]]; then
      echo "count${install_kind:+ $install_kind $install_root}"
    else
      echo "$rule exited $rc"
      exit 3
    fi
  )
  status=$?
  set -e
  judge "$row" "$expected" "$status" "$got"
}

# Arguments of both: the home folder, the path, what is expected, the type. A row of
# is_install_folder expects `skip <kind> <folder>` or `count`.
match_case() {
  rule_case is_runner_log "$@"
}

install_case() {
  rule_case is_install_folder "$@"
}

# Arguments: the path and what is expected, `skip` or `count`. The rule reads the path alone.
bun_case() {
  rule_case in_bun_install /home/u "$@"
}

# One string row of the sorting: its name, the home folder, the scan's records one a line, and
# the lines the script then prints of them, in any order. It makes no file.
sort_case() {
  local name=$1
  local home=$2
  local records=$3
  local got status
  local -a got_lines=()
  shift 3
  set +e
  got=$(
    exec 2>&1
    source_with_home "$home"
    declare -a counted=() runner_logs=()
    declare -A work_counts=() cache_counts=() name_counts=()
    changed=$records
    sort_changes
    print_paths "${label_changed#check-linux: }" "${counted[@]}"
    print_paths "${label_not_counted#check-linux: }" "${runner_logs[@]}"
    print_counts "${label_work#check-linux: }" work_counts
    print_counts "${label_cache#check-linux: }" cache_counts
    print_counts "${label_names#check-linux: }" name_counts
  )
  status=$?
  set -e
  mapfile -t got_lines <<< "$got"
  judge "$name" "$(sorted_lines "$@")" "$status" "$(sorted_lines "${got_lines[@]}")"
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

# The scan when the listing of the home folder's names prints them all and then fails: of the
# script's two calls of find, that listing alone names a -maxdepth.
scan_with_failed_listing() {
  find() {
    local argument
    command find "$@" || return
    for argument in "$@"; do
      if [[ $argument == -maxdepth ]]; then
        return 1
      fi
    done
  }
  prove_home_unchanged
}

# The scan when the same listing fails before it prints a name.
scan_with_empty_listing() {
  find() {
    local argument
    for argument in "$@"; do
      if [[ $argument == -maxdepth ]]; then
        return 1
      fi
    done
    command find "$@"
  }
  prove_home_unchanged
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
  local folder=${1:-$case_home/work}
  local number name
  for ((number = 1; number <= many_files; number++)); do
    printf -v name "$many_name_format" "$number"
    echo new > "$folder/$name"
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

# The work folders of the two runners, one with a checkout, and bun's cache with one package.
readonly cached_package=.bun/install/cache/pkg@1.0.0@@@1
make_install_folders() {
  mkdir -p "$case_home/actions-runner-one/_work/repo" "$case_home/actions-runner-two/_work" \
    "$case_home/$cached_package"
  echo index > "$case_home/$cached_package/index.js"
}

create_checkout_file() {
  echo new > "$case_home/actions-runner-one/_work/repo/new.txt"
}

make_checkout() {
  local repo=$case_home/actions-runner-one/_work/repo
  make_install_folders
  echo old > "$repo/written.txt"
  echo old > "$repo/rights.txt"
  echo old > "$repo/gone.txt"
  mkdir "$repo/gone-folder"
}

change_checkout() {
  local repo=$case_home/actions-runner-one/_work/repo
  echo more >> "$repo/written.txt"
  chmod 600 "$repo/rights.txt"
  rm "$repo/gone.txt"
  mkdir "$repo/new-folder"
  rmdir "$repo/gone-folder"
  ln -s written.txt "$repo/new-link"
}

create_work_file() {
  echo new > "$case_home/actions-runner-one/_work/new.txt"
}

change_cache() {
  echo more >> "$case_home/$cached_package/index.js"
  mkdir "$case_home/.bun/install/cache/pkg@2.0.0@@@1"
  echo index > "$case_home/.bun/install/cache/pkg@2.0.0@@@1/index.js"
}

create_file_in_each_install_folder() {
  echo new > "$case_home/actions-runner-one/_work/new.txt"
  echo new > "$case_home/actions-runner-two/_work/new.txt"
  echo new > "$case_home/.bun/install/cache/new.txt"
}

create_checkout_file_and_append_log_and_old_file() {
  create_checkout_file
  append_log_and_old_file
}

# Links in a runner's work folder that lead to other work outside it.
make_links_out_of_work() {
  make_install_folders
  ln -s ../../work/old.txt "$case_home/actions-runner-one/_work/to-file"
  ln -s ../../work "$case_home/actions-runner-one/_work/to-folder"
}

# In two more runners' folders, a file and a link named _work in place of the work folder.
make_work_file_and_link() {
  mkdir "$case_home/actions-runner-three" "$case_home/actions-runner-four"
  echo three > "$case_home/actions-runner-three/_work"
  ln -s ../work "$case_home/actions-runner-four/_work"
}

change_work_file_and_link() {
  echo more >> "$case_home/actions-runner-three/_work"
  touch -h "$case_home/actions-runner-four/_work"
}

make_cache_file() {
  mkdir -p "$case_home/.bun/install"
  echo cache > "$case_home/.bun/install/cache"
}

append_cache_file() {
  echo more >> "$case_home/.bun/install/cache"
}

make_cache_link() {
  mkdir -p "$case_home/.bun/install" "$case_home/elsewhere"
  echo x > "$case_home/elsewhere/x"
  ln -s ../../elsewhere "$case_home/.bun/install/cache"
}

change_cache_link() {
  echo more >> "$case_home/elsewhere/x"
  touch -h "$case_home/.bun/install/cache"
}

readonly near_files=(actions-runner-one_work/x actions-runner-one/_work2/x
  actions-runner-one/sub/_work/x .bun/install/cache2/x dir/.bun/install/cache/x
  .npm/_cacache/x .npm/_logs/x)
make_near_files() {
  local file
  for file in "${near_files[@]}"; do
    mkdir -p "$case_home/${file%/*}"
    echo old > "$case_home/$file"
  done
}

append_near_files() {
  local file
  for file in "${near_files[@]}"; do
    echo more >> "$case_home/$file"
  done
}

# A line break in the name of a file inside a work folder, and one in the name of a folder
# outside, which then holds a copy of the fake home's path down to bun's cache.
make_line_break_install_names() {
  local folder=$case_home/x$'\n'$case_home/.bun/install/cache
  make_install_folders
  echo old > "$case_home/actions-runner-one/_work/a"$'\n'b
  mkdir -p "$folder"
  echo leaf > "$folder/leaf"
}

append_line_break_install_names() {
  echo more >> "$case_home/actions-runner-one/_work/a"$'\n'b
  echo more >> "$case_home/x"$'\n'"$case_home/.bun/install/cache/leaf"
}

remove_work_folder() {
  rm -r "$case_home/actions-runner-one/_work"
}

remove_cache_folder() {
  rm -r "$case_home/.bun/install/cache"
}

make_closed_checkout_folder() {
  make_install_folders
  mkdir "$case_home/actions-runner-one/_work/repo/closed"
  chmod 000 "$case_home/actions-runner-one/_work/repo/closed"
}

create_checkout_file_and_cached_file() {
  create_checkout_file
  echo new > "$case_home/$cached_package/new.js"
}

create_many_cached_files() {
  create_many_files "$case_home/$cached_package"
}

# A package as bun installs it in a project: its file is a second name of the cached one.
readonly bun_package=node_modules/.bun/pkg@1.0.0
readonly package_file=$bun_package/node_modules/pkg/index.js
install_package() {
  local project=$1
  mkdir -p "$case_home/$project/${package_file%/*}"
  ln "$case_home/$cached_package/index.js" "$case_home/$project/$package_file"
}

make_project() {
  make_install_folders
  install_package proj
}

make_two_projects() {
  make_project
  install_package proj-two
}

# The same package installed in a runner's checkout: one more name of the cached file.
link_cached_file_into_checkout() {
  ln "$case_home/$cached_package/index.js" "$case_home/actions-runner-one/_work/repo/index.js"
}

append_package_file() {
  echo more >> "$case_home/proj/$package_file"
}

change_package_file_rights() {
  chmod 600 "$case_home/proj/$package_file"
}

make_uncached_package() {
  make_install_folders
  mkdir -p "$case_home/proj/$bun_package"
  echo a > "$case_home/proj/$bun_package/a.js"
  ln "$case_home/proj/$bun_package/a.js" "$case_home/proj/$bun_package/b.js"
}

change_uncached_package_rights() {
  chmod 600 "$case_home/proj/$bun_package/a.js"
}

make_checkout_file_with_name_in_project() {
  make_install_folders
  mkdir -p "$case_home/proj/$bun_package"
  echo a > "$case_home/actions-runner-one/_work/repo/a.js"
  ln "$case_home/actions-runner-one/_work/repo/a.js" "$case_home/proj/$bun_package/a.js"
}

change_checkout_file_rights() {
  chmod 600 "$case_home/actions-runner-one/_work/repo/a.js"
}

make_names_outside_packages() {
  make_install_folders
  mkdir "$case_home/.npm"
  ln "$case_home/$cached_package/index.js" "$case_home/work/index.js"
  ln "$case_home/$cached_package/index.js" "$case_home/.npm/index.js"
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

install_case /home/u /home/u/actions-runner-a/_work 'skip work /home/u/actions-runner-a/_work' d
install_case /home/u /home/u/actions-runner-a/_work count f
install_case /home/u /home/u/actions-runner-a/_work count l
install_case /home/u /home/u/actions-runner-a/_work/repo/x.js \
  'skip work /home/u/actions-runner-a/_work'
install_case /home/u /home/u/actions-runner-a/_work/link \
  'skip work /home/u/actions-runner-a/_work' l
install_case /home/u /home/u/actions-runner-/_work/x 'skip work /home/u/actions-runner-/_work'
install_case /home/u '/home/u/actions-runner-a b.c+d/_work/x' \
  'skip work /home/u/actions-runner-a b.c+d/_work'
install_case /home/u '/home/u/actions-runner-'$'\xff\xfe''/_work/x' \
  'skip work /home/u/actions-runner-'$'\xff\xfe''/_work'
install_case /home/u '/home/u/actions-runner-a?b/_work/a?b' \
  'skip work /home/u/actions-runner-a?b/_work'
install_case /home/u /home/u/actions-runner-a_work/x count
install_case /home/u /home/u/actions-runner-a/_work2/x count
install_case /home/u /home/u/actions-runner-a/_work2 count d
install_case /home/u /home/u/actions-runner-a/x_work/y count
install_case /home/u /home/u/actions-runner-a/sub/_work/x count
install_case /home/u /home/u/actions-runner/_work/x count
install_case /home/u /home/u/x-actions-runner-a/_work/x count
install_case /home/u /home/u/dir/actions-runner-a/_work/x count
install_case /home/u /home/u/dir/home/u/actions-runner-a/_work/x count
install_case /home/u /home/u/actions-runner-a/_WORK/x count
install_case /home/u '/home/u/actions-runner-a/_work /x' count
install_case /home/u '/home/u/work/x?/home/u/actions-runner-a/_work/y' count
install_case /home/u /home/u/actions-runner-a/.runner count
install_case /home/u /home/u/.bun/install/cache 'skip cache /home/u/.bun/install/cache' d
install_case /home/u /home/u/.bun/install/cache count f
install_case /home/u /home/u/.bun/install/cache count l
install_case /home/u /home/u/.bun/install/cache/pkg@1.0.0@@@1/index.js \
  'skip cache /home/u/.bun/install/cache'
install_case /home/u '/home/u/.bun/install/cache/a b?c' 'skip cache /home/u/.bun/install/cache'
install_case /home/u /home/u/.bun/install count d
install_case /home/u /home/u/.bun/bin/bun count
install_case /home/u /home/u/.bun/install/cache2/x count
install_case /home/u /home/u/.bun/install/x/cache/y count
install_case /home/u /home/u/xbun/install/cache/x count
install_case /home/u /home/u/.bunx/install/cache/x count
install_case /home/u /home/u/dir/.bun/install/cache/x count
install_case /home/u '/home/u/work/x?/home/u/.bun/install/cache/y' count
install_case /home/u /home/u/.bun/install/Cache/x count
install_case /home/u /home/u/.npm/_cacache/x count
install_case /home/u /home/u/.npm/_logs/x.log count
install_case /home/u /home/u/.cache/x count
install_case '/home/u(1).x+[y]' '/home/u(1).x+[y]/actions-runner-a/_work/x' \
  'skip work /home/u(1).x+[y]/actions-runner-a/_work'
install_case '/home/u(1).x+[y]' '/home/u(1).x+[y]/.bun/install/cache/x' \
  'skip cache /home/u(1).x+[y]/.bun/install/cache'
install_case /home/u.x /home/uZx/actions-runner-a/_work/x count
install_case /home/u.x /home/uZx/.bun/install/cache/x count
install_case /home/u/ /home/u/actions-runner-a/_work/x 'skip work /home/u/actions-runner-a/_work'
install_case /home/u/ /home/u/.bun/install/cache/x 'skip cache /home/u/.bun/install/cache'
install_case / /actions-runner-a/_work/x 'skip work /actions-runner-a/_work'
install_case / /.bun/install/cache/x 'skip cache /.bun/install/cache'
install_case '/home/u v' '/home/u v/.bun/install/cache/x' 'skip cache /home/u v/.bun/install/cache'

bun_case /home/u/proj/node_modules/.bun/pkg@1.0.0/node_modules/pkg/index.js skip
bun_case /home/u/proj/node_modules/.bun/@scope+pkg@1.0.0+ef9f/node_modules/@scope/pkg/a.js skip
bun_case /home/u/node_modules/.bun/pkg@1.0.0/x.js skip
bun_case '/home/u/a b/node_modules/.bun/p q/x y.js' skip
bun_case /home/u/proj/packages/app/node_modules/.bun/p/x.js skip
bun_case /home/u/proj/node_modules/.bun/x.js count
bun_case /home/u/proj/node_modules/.bun/p count
bun_case /home/u/proj/node_modules/xbun/p/x.js count
bun_case /home/u/proj/node_modules/.bunx/p/x.js count
bun_case /home/u/proj/xnode_modules/.bun/p/x.js count
bun_case /home/u/proj/node_modules2/.bun/p/x.js count
bun_case /home/u/proj/node_modules/pkg/x.js count
bun_case /home/u/proj/node_modules/pkg/.bun/x.js count
bun_case /home/u/proj/Node_Modules/.bun/p/x.js count
bun_case /home/u/proj/.bun/p/x.js count
bun_case /home/u/.npm/_cacache/x.js count
bun_case /home/u/work/a.js count

readonly cached=/home/u/.bun/install/cache/pkg@1.0.0@@@1/a.js
readonly installed=/home/u/proj/node_modules/.bun/pkg@1.0.0/node_modules/pkg/a.js
readonly cached_one="$label_cache: 1 changed in /home/u/.bun/install/cache"

sort_case 'a cached file, then its other name' /home/u \
  "rf7:10 $cached"$'\n'"rf7:10 $installed" \
  "$cached_one" "$label_names: 1 changed in /home/u/proj"
sort_case 'the other name, then its cached file' /home/u \
  "rf7:10 $installed"$'\n'"rf7:10 $cached" \
  "$cached_one" "$label_names: 1 changed in /home/u/proj"
sort_case 'the inode of a cached file on another device' /home/u \
  "rf7:10 $cached"$'\n'"rf8:10 $installed" \
  "$cached_one" "$label_changed: $installed"
sort_case 'blanks inside and at the end of a path' /home/u \
  $'wf7:20 /home/u/blanks  two/  c .js\nwf7:21 /home/u/work/end ' \
  "$label_changed: /home/u/blanks  two/  c .js" "$label_changed: /home/u/work/end "
sort_case 'a link in the cache with the inode of a package file' /home/u \
  "rl7:10 $cached"$'\n'"rf7:10 $installed" \
  "$cached_one" "$label_changed: $installed"
sort_case 'a link in a package with the inode of a cached file' /home/u \
  "rf7:10 $cached"$'\n'"rl7:10 $installed" \
  "$cached_one" "$label_changed: $installed"
sort_case 'a folder in a package with the inode of a cached file' /home/u \
  "rf7:10 $cached"$'\n'"rd7:10 $installed" \
  "$cached_one" "$label_changed: $installed"
sort_case 'a package file whose cached file the scan did not show as changed' /home/u \
  "rf7:10 $installed" "$label_changed: $installed"
sort_case 'a package file written, beside its cached file' /home/u \
  "rf7:10 $cached"$'\n'"wf7:10 $installed" \
  "$cached_one" "$label_changed: $installed"

# Quotes, brackets, a dollar and globs in the home and in the names of the folders counted.
readonly odd_home='/home/u(1).x+[y] v'
readonly odd_name=']"'\''$x*'
readonly in_package=node_modules/.bun/p
sort_case 'characters the shell reads in the names of folders' "$odd_home" \
  "wf7:1 $odd_home/actions-runner-a$odd_name d/_work/x  y
wd7:2 $odd_home/actions-runner-a$odd_name d/_work
wf7:3 $odd_home/actions-runner-@/_work/x
wf7:4 $odd_home/actions-runner-*/_work/x
rf7:10 $odd_home/.bun/install/cache/p@1@@@1/a.js
rf7:11 $odd_home/.bun/install/cache/p@1@@@1/b.js
rd7:11 $odd_home/elsewhere/$in_package/folder
rf7:10 $odd_home/proj $odd_name/$in_package/a.js
rf7:10 $odd_home/@/$in_package/a.js
rf7:10 $odd_home/*/$in_package/a.js
wf7:10 $odd_home/written/$in_package/a.js
rf8:10 $odd_home/other-device/$in_package/a.js
rl7:11 $odd_home/link-type/$in_package/b.js
rf7:12 $odd_home/no-such-id/$in_package/c.js
rf7:13 $odd_home/blanks  two/  c .js
wf7:14 $odd_home/work/x?$odd_home/.bun/install/cache/y
rf7:10 $odd_home/early?$odd_home/.bun/install/cache/p@1@@@1/a.js" \
  "$label_work: 2 changed in $odd_home/actions-runner-a$odd_name d/_work" \
  "$label_work: 1 changed in $odd_home/actions-runner-@/_work" \
  "$label_work: 1 changed in $odd_home/actions-runner-*/_work" \
  "$label_cache: 2 changed in $odd_home/.bun/install/cache" \
  "$label_names: 1 changed in $odd_home/proj $odd_name" \
  "$label_names: 1 changed in $odd_home/@" \
  "$label_names: 1 changed in $odd_home/*" \
  "$label_changed: $odd_home/elsewhere/$in_package/folder" \
  "$label_changed: $odd_home/written/$in_package/a.js" \
  "$label_changed: $odd_home/other-device/$in_package/a.js" \
  "$label_changed: $odd_home/link-type/$in_package/b.js" \
  "$label_changed: $odd_home/no-such-id/$in_package/c.js" \
  "$label_changed: $odd_home/blanks  two/  c .js" \
  "$label_changed: $odd_home/work/x?$odd_home/.bun/install/cache/y" \
  "$label_changed: $odd_home/early?$odd_home/.bun/install/cache/p@1@@@1/a.js"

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

run_case 'the listing of the names fails after printing them' nothing nothing \
  scan_with_failed_listing
expect 1 "$line_no" "$line_listing_failed"

run_case 'the listing of the names fails before it prints one' nothing nothing \
  scan_with_empty_listing
expect 1 "$line_no" "$line_listing_failed"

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

run_case "a file made in a runner's checkout" make_install_folders create_checkout_file
expect 0 "$line_apart" "$label_work: 2 changed in $case_home/actions-runner-one/_work"

run_case "every kind of change in a runner's checkout" make_checkout change_checkout
expect 0 "$line_apart" "$label_work: 5 changed in $case_home/actions-runner-one/_work"

run_case "a file made directly in a runner's work folder" make_install_folders create_work_file
expect 0 "$line_apart" "$label_work: 2 changed in $case_home/actions-runner-one/_work"

run_case "a cached package written and one added to bun's cache" make_install_folders change_cache
expect 0 "$line_apart" "$label_cache: 4 changed in $case_home/.bun/install/cache"

run_case "two runners' work folders and bun's cache" make_install_folders \
  create_file_in_each_install_folder
expect 0 "$line_apart" \
  "$label_work: 2 changed in $case_home/actions-runner-one/_work" \
  "$label_work: 2 changed in $case_home/actions-runner-two/_work" \
  "$label_cache: 2 changed in $case_home/.bun/install/cache"

run_case 'a work folder, a log and something else' make_install_folders \
  create_checkout_file_and_append_log_and_old_file
expect 1 "$line_no" \
  "$label_changed: $case_home/work/old.txt" \
  "$label_not_counted: $case_home/actions-runner-one/_diag/Runner_1.log" \
  "$label_work: 2 changed in $case_home/actions-runner-one/_work"

run_case 'a file that links in a work folder lead to' make_links_out_of_work append_old_file
expect 1 "$line_no" "$label_changed: $case_home/work/old.txt"

run_case "a file and a link named _work in a runner's folder" make_work_file_and_link \
  change_work_file_and_link
expect 1 "$line_no" \
  "$label_changed: $case_home/actions-runner-three/_work" \
  "$label_changed: $case_home/actions-runner-four/_work"

run_case "a file in place of bun's cache" make_cache_file append_cache_file
expect 1 "$line_no" "$label_changed: $case_home/.bun/install/cache"

run_case "a link in place of bun's cache" make_cache_link change_cache_link
expect 1 "$line_no" \
  "$label_changed: $case_home/elsewhere/x" \
  "$label_changed: $case_home/.bun/install/cache"

run_case "folders named nearly like a work folder or bun's cache" make_near_files \
  append_near_files
expect 1 "$line_no" "${near_files[@]/#/$label_changed: $case_home/}"

run_case 'line breaks in names in and outside the folders of installs' \
  make_line_break_install_names append_line_break_install_names
expect 1 "$line_no" \
  "$label_changed: $case_home/x?$case_home/.bun/install/cache/leaf" \
  "$label_work: 1 changed in $case_home/actions-runner-one/_work"

run_case "a runner's work folder removed" make_install_folders remove_work_folder
expect 1 "$line_no" "$label_changed: $case_home/actions-runner-one"

run_case "bun's cache removed" make_install_folders remove_cache_folder
expect 1 "$line_no" "$label_changed: $case_home/.bun/install"

run_case 'a folder the scan cannot read in a work folder' make_closed_checkout_folder nothing
expect 1 "$line_no" "$line_scan_failed"

run_case 'folders of installs in a home written with a slash at its end' make_install_folders \
  create_checkout_file_and_cached_file prove_home_unchanged /
expect 0 "$line_apart" \
  "$label_work: 2 changed in $case_home/actions-runner-one/_work" \
  "$label_cache: 2 changed in $case_home/.bun/install/cache"

run_case "many paths changed in bun's cache and no room for a temporary file" \
  make_install_folders create_many_cached_files scan_without_temp_files
expect 0 "$line_apart" \
  "$label_cache: $((many_files + 1)) changed in $case_home/.bun/install/cache"

run_case "a project's package file when a checkout links the same cached file" make_project \
  link_cached_file_into_checkout
expect 0 "$line_apart" \
  "$label_work: 2 changed in $case_home/actions-runner-one/_work" \
  "$label_cache: 1 changed in $case_home/.bun/install/cache" \
  "$label_names: 1 changed in $case_home/proj"

run_case "a project's package file written" make_project append_package_file
expect 1 "$line_no" \
  "$label_changed: $case_home/proj/$package_file" \
  "$label_cache: 1 changed in $case_home/.bun/install/cache"

# The record alone changes, as it does when a link is made, so the scan cannot tell them apart.
run_case "a project's package file, another name of a cached file, given other rights" \
  make_project change_package_file_rights
expect 0 "$line_apart" \
  "$label_cache: 1 changed in $case_home/.bun/install/cache" \
  "$label_names: 1 changed in $case_home/proj"

run_case 'two names of a package file that is not in the cache' make_uncached_package \
  change_uncached_package_rights
expect 1 "$line_no" \
  "$label_changed: $case_home/proj/$bun_package/a.js" \
  "$label_changed: $case_home/proj/$bun_package/b.js"

run_case "a project's package file that is another name of a checkout's file" \
  make_checkout_file_with_name_in_project change_checkout_file_rights
expect 1 "$line_no" \
  "$label_changed: $case_home/proj/$bun_package/a.js" \
  "$label_work: 1 changed in $case_home/actions-runner-one/_work"

run_case 'package files of two projects when a checkout links the same cached file' \
  make_two_projects link_cached_file_into_checkout
expect 0 "$line_apart" \
  "$label_work: 2 changed in $case_home/actions-runner-one/_work" \
  "$label_cache: 1 changed in $case_home/.bun/install/cache" \
  "$label_names: 1 changed in $case_home/proj" \
  "$label_names: 1 changed in $case_home/proj-two"

run_case 'other names of a cached file outside the packages of a project' \
  make_names_outside_packages link_cached_file_into_checkout
expect 1 "$line_no" \
  "$label_changed: $case_home/work/index.js" \
  "$label_changed: $case_home/.npm/index.js" \
  "$label_work: 2 changed in $case_home/actions-runner-one/_work" \
  "$label_cache: 1 changed in $case_home/.bun/install/cache"

if ((failed_rows > 0)); then
  echo "check-linux test: FAILED ($failed_rows rows)"
  exit 1
fi
echo 'check-linux test: passed'
