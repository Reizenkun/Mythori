#!/usr/bin/env bash
# Tries how the Linux check closes the home folder to its steps, on fake home folders under
# /tmp: that nothing there can be written, that the steps still have what they need, and that
# the proof says yes only where both the kernel's mount table and a try at a folder say so.
# Then that a list of left processes which could not be read is not taken for an empty one.
# Everything it writes lies in one folder under /tmp, removed at the end. Run it in WSL, from
# the repository root:
#   wsl.exe -d Ubuntu-24.04 -- bash scripts/test/check-linux.test.sh
set -euo pipefail

script=$(realpath -- "$(dirname -- "${BASH_SOURCE[0]}")/../check-linux.sh")
readonly script

if [[ $EUID -eq 0 ]]; then
  echo 'check-linux test: refused: root keeps its capabilities and writes through the rights' \
    'of a folder, so the rows about the user and about rights cannot hold; run the test as' \
    'another user' >&2
  exit 2
fi
# The proof prints real paths, so the rows' folders are named by theirs.
tmp_base=$(realpath -- /tmp)

# The test's folder is the one mktemp made for this run: its random name is held here, and
# nothing is removed by a fixed name.
root=''
remove_root() {
  if [[ -n $root && -d $root ]]; then
    # The row about the rights of a folder leaves one that cannot be written.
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

failed_rows=0

# The read-only home folder of the steps. Each row makes a fake home folder of its own, with a
# space in its path, starts the script as the run starts it, and reads the exit status, the
# last line of the output and, where nothing may have changed, a listing of the home folder
# before and after.

# How long a row's command may take before the row fails.
readonly ROW_SECONDS=60
readonly proof='check-linux: home folder closed to the steps:'
readonly read_only='*: Read-only file system'
uid=$(id -u)
gid=$(id -g)
real_mount=$(command -v mount)
readonly uid gid real_mount

row_count=0
row_name=''
row_dir=''
row_home=''
row_work=''
row_out=''
row_status=0
row_said=()
row_last=''
row_faults=()

# Arguments: the row's name and, where it matters, the name of its home folder.
new_row() {
  row_count=$((row_count + 1))
  row_name=$1
  row_dir="$root/closed home $row_count"
  row_home=$row_dir/${2:-home}
  row_work=$row_home/mythori-check
  row_out=$row_dir/out
  row_faults=()
  mkdir -p -- "$row_work/home" "$row_home/project" "$row_out"
  echo old > "$row_home/project/old.txt"
  echo old > "$row_home/top.txt"
}

fault() {
  row_faults+=("$1")
}

# Everything in the row's folder apart from the run's folder and the markers, where a command
# may write: kind, rights, size, both times and path.
list_row() {
  find "$row_dir" \( -samefile "$row_work" -o -samefile "$row_out" \) -prune -o \
    -printf '%y %m %s %T@ %C@ %p\0' | LC_ALL=C sort -z > "$1"
}

# Runs the command with HOME in the run's folder, as the steps have it.
run_row() {
  row_status=0
  row_last=''
  list_row "$root/before" || fault 'harness: the listing before the command failed'
  HOME=$row_work/home LC_ALL=C timeout --kill-after=5 "$ROW_SECONDS" "$@" \
    > "$root/said" 2>&1 < /dev/null || row_status=$?
  list_row "$root/after" || fault 'harness: the listing after the command failed'
  case $row_status in
    124 | 137) fault "harness: the command did not end in $ROW_SECONDS seconds" ;;
    126 | 127) fault 'harness: a program of the row could not be started' ;;
  esac
  mapfile -t row_said < "$root/said"
  if ((${#row_said[@]} > 0)); then
    row_last=${row_said[-1]}
  fi
}

# Runs a line of bash in the sandbox. There $1 is the home folder, $2 the run's folder and $3
# the folder for markers.
run_closed() {
  run_row bash "$script" sandbox "$row_home" "$row_work" \
    bash -c "$1" bash "$row_home" "$row_work" "$row_out"
}

# Runs the proof in the sandbox. Arguments: the home folder and the run's folder as the row
# writes them, the row's own when it gives none.
run_proof() {
  local home=${1:-$row_home}
  local work=${2:-$row_work}
  run_row bash "$script" sandbox "$home" "$work" bash "$script" prove "$home" "$work"
}

# The same proof where a mount was made before the sandbox, by a line of bash in which $1 is
# the home folder.
run_proof_after_mount() {
  run_row unshare --user --map-root-user --mount -- \
    bash -c "$1 && echo outer-ready && shift &&
      exec unshare --user --map-user=$uid --map-group=$gid -- \"\$@\"" bash "$row_home" \
    bash "$script" sandbox "$row_home" "$row_work" \
    bash "$script" prove "$row_home" "$row_work"
}

expect_status() {
  if [[ $row_status -ne $1 ]]; then
    fault "exit $row_status, expected $1"
  fi
}

expect_last() {
  if [[ $row_last != "$1" ]]; then
    fault "the last line is not: $1"
  fi
}

# The argument is a pattern.
expect_last_like() {
  if [[ $row_last != $1 ]]; then
    fault "the last line is not like: $1"
  fi
}

expect_line() {
  local line
  for line in "${row_said[@]}"; do
    if [[ $line == "$1" ]]; then
      return
    fi
  done
  fault "no line of the output is: $1"
}

expect_same_listing() {
  if ! cmp -s -- "$root/before" "$root/after"; then
    fault 'the home folder changed'
  fi
}

expect_no_marker() {
  if [[ -n $(ls -A -- "$row_out") ]]; then
    fault 'the command ran'
  fi
}

end_row() {
  if ((${#row_faults[@]} == 0)); then
    echo "ok: $row_name"
    return
  fi
  failed_rows=$((failed_rows + 1))
  echo "FAILED: $row_name"
  printf '  %s\n' "${row_faults[@]}"
  echo '  output:'
  printf '    %s\n' "${row_said[@]}"
}

# Arguments: the row's name, and a line of bash whose last command tries to write the home.
refused_row() {
  new_row "in the sandbox: $1"
  run_closed "$2"
  expect_status 1
  expect_last_like "$read_only"
  expect_same_listing
  end_row
}

refused_row 'a new file' 'echo new > "$1/new.txt"'
refused_row 'a new file deep in a folder' 'echo new > "$1/project/new.txt"'
refused_row 'an old file appended to' 'echo more >> "$1/project/old.txt"'
refused_row 'an old file emptied' ': > "$1/project/old.txt"'
refused_row 'a folder made' 'mkdir "$1/project/new"'
refused_row 'a file removed' 'rm "$1/project/old.txt"'
refused_row 'a file renamed' 'mv "$1/project/old.txt" "$1/project/moved.txt"'
refused_row "a file's rights changed" 'chmod 600 "$1/project/old.txt"'
refused_row "a file's time changed" 'touch -d 2001-01-01 "$1/project/old.txt"'
refused_row 'a link made' 'ln -s old.txt "$1/project/link"'
refused_row 'a fifo made' 'mkfifo "$1/project/fifo"'
refused_row "a second name in the home of a file in the run's folder" \
  'echo new > "$2/new.txt" && ln "$2/new.txt" "$1/project/new.txt"'
refused_row "a write through a link in the run's folder that leads into the home" \
  'ln -s "$1/project" "$2/way" && echo new > "$2/way/new.txt"'

new_row "in the sandbox: a second name in the run's folder of a file in the home"
run_closed 'ln "$1/project/old.txt" "$2/old.txt"'
expect_status 1
expect_last_like '*Invalid cross-device link'
expect_same_listing
end_row

new_row "in the sandbox: a file written in the run's folder is there afterwards"
run_closed 'echo data > "$2/new.txt"'
expect_status 0
if [[ ! -f $row_work/new.txt || $(< "$row_work/new.txt") != data ]]; then
  fault "the file is not in the run's folder, or without its data"
fi
expect_same_listing
end_row

new_row 'in the sandbox: a file of the home is read'
run_closed 'cat "$1/project/old.txt"'
expect_status 0
expect_last old
expect_same_listing
end_row

new_row 'in the sandbox: the user and group are the same, with no capability'
run_closed 'echo "$(id -u) $(id -g) $(sed -n "s/^CapEff:[[:space:]]*//p" /proc/self/status)"'
expect_status 0
expect_last "$uid $gid 0000000000000000"
expect_same_listing
end_row

new_row 'in the sandbox: the rights of a folder hold'
run_closed 'mkdir "$2/closed" && chmod 555 "$2/closed" && echo new > "$2/closed/new.txt"'
expect_status 1
expect_last_like '*: Permission denied'
expect_same_listing
end_row

new_row "in the sandbox: the command's exit status comes back"
run_closed 'exit 7'
expect_status 7
expect_same_listing
end_row

new_row 'the sandbox started from a folder of the home'
run_row env --chdir="$row_home/project" bash "$script" sandbox "$row_home" "$row_work" \
  bash -c 'echo new > here.txt && pwd -P'
expect_status 0
expect_last "$row_work"
expect_same_listing
end_row

# Arguments: the row's name, and what root of a new namespace inside the sandbox tries first.
escape_row() {
  new_row "in a new namespace inside the sandbox: $1"
  run_closed 'exec unshare --user --map-root-user --mount -- bash -c '\''
    echo "entered as $(id -u)"
    '"$2"'
    echo new > "$1/new.txt"'\'' bash "$1"'
  expect_status 1
  expect_line 'entered as 0'
  expect_last_like "$read_only"
  expect_same_listing
  end_row
}

escape_row 'the home mounted for writing, then a write' 'mount -o remount,bind,rw -- "$1"'
escape_row 'the home unmounted, then a write' 'umount -l -- "$1"'

readonly leave_marker='echo ran > "$1/ran"'

new_row "the run's folder is missing: the command does not run"
run_row bash "$script" sandbox "$row_home" "$row_home/absent" \
  bash -c "$leave_marker" bash "$row_out"
expect_status 1
expect_last "check-linux: could not make $row_home read-only for the steps; mount said why above"
expect_no_marker
expect_same_listing
end_row

new_row 'the home folder is missing: the command does not run'
run_row bash "$script" sandbox "$row_dir/absent" "$row_work" \
  bash -c "$leave_marker" bash "$row_out"
expect_status 1
expect_last "check-linux: could not make $row_dir/absent read-only for the steps; mount said why above"
expect_no_marker
expect_same_listing
end_row

# Makes a program for the row that is found before the one of the same name; its text comes on
# standard input.
make_stub() {
  mkdir -- "$row_dir/stubs"
  cat > "$row_dir/stubs/$1"
  chmod +x "$row_dir/stubs/$1"
}

# A mount that ends with the status given when it is asked to remount, and is the real one
# otherwise.
make_mount_stub() {
  make_stub mount << STUB
#!/usr/bin/env bash
for argument in "\$@"; do
  if [[ \$argument == remount,* ]]; then
    exit $1
  fi
done
exec $real_mount "\$@"
STUB
}

new_row 'unshare fails: the command does not run'
make_stub unshare << 'STUB'
#!/usr/bin/env bash
exit 1
STUB
run_row env PATH="$row_dir/stubs:$PATH" bash "$script" sandbox "$row_home" "$row_work" \
  bash -c "$leave_marker" bash "$row_out"
expect_status 1
expect_last ''
expect_no_marker
expect_same_listing
end_row

new_row 'the remount fails: the command does not run'
make_mount_stub 1
run_row env PATH="$row_dir/stubs:$PATH" bash "$script" sandbox "$row_home" "$row_work" \
  bash -c "$leave_marker" bash "$row_out"
expect_status 1
expect_last "check-linux: could not make $row_home read-only for the steps; mount said why above"
expect_no_marker
expect_same_listing
end_row

new_row 'the proof in the sandbox'
run_proof
expect_status 0
expect_last "$proof yes"
expect_same_listing
end_row

new_row 'the proof with no sandbox'
run_row bash "$script" prove "$row_home" "$row_work"
expect_status 1
expect_last "$proof NO, nothing is mounted at $row_home"
expect_same_listing
end_row

new_row 'the proof when the remount does nothing and says it did'
make_mount_stub 0
run_row env PATH="$row_dir/stubs:$PATH" bash "$script" sandbox "$row_home" "$row_work" \
  bash "$script" prove "$row_home" "$row_work"
expect_status 1
expect_last_like "$proof NO, $row_home is mounted for writing (rw*"
expect_same_listing
end_row

new_row 'the proof when the home folder is missing'
run_row bash "$script" prove "$row_dir/absent" "$row_work"
expect_status 1
expect_last "$proof NOT PROVEN, $row_dir/absent or $row_work is not there"
expect_same_listing
end_row

new_row 'the proof when a folder of the home is mounted on another one'
mkdir -- "$row_home/mounted"
run_proof_after_mount 'mount --bind -- "$1/project" "$1/mounted"'
expect_status 1
expect_line outer-ready
expect_last_like "$proof NO, the mounts inside $row_home are not the run's folder alone: */home/mounted*"
expect_same_listing
end_row

new_row 'the proof when a file system of its own is mounted in the home'
mkdir -- "$row_home/mounted"
run_proof_after_mount 'mount -t tmpfs none "$1/mounted"'
expect_status 1
expect_line outer-ready
expect_last_like "$proof NO, the mounts inside $row_home are not the run's folder alone: */home/mounted*"
expect_same_listing
end_row

new_row 'the proof when the home is a mount point already'
run_proof_after_mount 'mount --bind -- "$1" "$1"'
expect_status 0
expect_line outer-ready
expect_last "$proof yes"
expect_same_listing
end_row

# Takes the name of the proof's folder before the proof does: the name ends in the pid, and
# every program on the way to the proof is started in place of the one before. Arguments: the
# row's name, and a line of bash that makes the object $probe. Afterwards the row reads the
# object itself, at $taken; a listing would show it as new.
start_taken_row() {
  local -a found
  new_row "the proof when its folder's name is taken by $1"
  run_row bash -c 'probe=$1/.mythori-check-probe.$$
    '"$2"' && exec bash "$3" sandbox "$1" "$2" bash "$3" prove "$1" "$2"' \
    bash "$row_home" "$row_work" "$script"
  expect_status 1
  expect_last_like "$proof NOT PROVEN, $row_home/.mythori-check-probe.* is already there"
  found=("$row_home"/.mythori-check-probe.*)
  taken=${found[0]}
}

start_taken_row 'a fifo' 'mkfifo "$probe"'
if [[ ! -p $taken ]]; then
  fault 'the fifo is gone'
fi
end_row

start_taken_row 'a link' 'ln -s /dev/null "$probe"'
if [[ ! -L $taken || $(readlink -- "$taken") != /dev/null ]]; then
  fault 'the link is gone or leads elsewhere'
fi
end_row

start_taken_row 'a file' 'echo mine > "$probe"'
if [[ ! -f $taken || $(< "$taken") != mine ]]; then
  fault 'the file is gone or its text changed'
fi
end_row

readonly odd_home_name=$'sp ace\ttab\nline\\back'

new_row 'the proof with blanks, a line break and a backslash in the name of the home' \
  "$odd_home_name"
run_proof
expect_status 0
expect_last "$proof yes"
expect_same_listing
end_row

new_row 'a new file in a home with blanks, a line break and a backslash in its name' \
  "$odd_home_name"
run_closed 'echo new > "$1/new.txt"'
expect_status 1
expect_last_like "$read_only"
expect_same_listing
end_row

new_row 'the proof with a home reached through a link'
ln -s home "$row_dir/link"
run_proof "$row_dir/link" "$row_dir/link/mythori-check"
expect_status 0
expect_last "$proof yes"
expect_same_listing
end_row

new_row 'the proof with a home written with a slash at its end'
run_proof "$row_home/" "$row_home//mythori-check"
expect_status 0
expect_last "$proof yes"
expect_same_listing
end_row

# The stub keeps a writable mount of the home aside and moves it on top after the remount: the
# table's last line at the home is then still the read-only one. -n, because the real mount
# would write the move into its own table in /run, which it may not, and exit with an error.
new_row 'the proof when a folder can be made although the table says read-only'
mkdir -- "$row_dir/aside"
make_stub mount << STUB
#!/usr/bin/env bash
aside='$row_dir/aside'
case " \$* " in
  *' --rbind '*)
    $real_mount --bind -- "\${@: -1}" "\$aside" || exit 90
    exec $real_mount "\$@"
    ;;
  *' remount,'*)
    $real_mount "\$@" || exit 91
    exec $real_mount -n --move -- "\$aside" "\${@: -1}"
    ;;
esac
exec $real_mount "\$@"
STUB
run_row env PATH="$row_dir/stubs:$PATH" bash "$script" sandbox "$row_home" "$row_work" \
  bash "$script" prove "$row_home" "$row_work"
expect_status 1
expect_last "$proof NO, a folder was made in $row_home"
if compgen -G "$row_home/.mythori-check-probe.*" > /dev/null; then
  fault 'the folder of the proof is left in the home'
fi
end_row

# Arguments: the row's name, and the status of a perl that makes no try.
failed_try_row() {
  new_row "the proof when $1"
  make_stub perl << STUB
#!/usr/bin/env bash
exit $2
STUB
  run_row env PATH="$row_dir/stubs:$PATH" bash "$script" sandbox "$row_home" "$row_work" \
    bash "$script" prove "$row_home" "$row_work"
  expect_status 1
  expect_last_like "$proof NOT PROVEN, the try at a folder in * ended with $2,*"
  expect_same_listing
  end_row
}

failed_try_row 'the try at a folder could not run' 127
failed_try_row 'the try at a folder was refused for another reason' 13

# The steps with stand-ins for all they start, so that a row sees only what stands before the
# first of them. There $1 is the script, $2 the home folder and $3 the run's folder.
readonly steps_with_stand_ins='source "$1"
  npm() { exit 97; }
  refuse_outside_scope() { :; }
  run_step() { echo "ran: $*"; }
  prove_install_complete() { :; }
  run_steps "$2" "$3"'

new_row 'the steps do not start where the home is open'
run_row bash -c "$steps_with_stand_ins" bash "$script" "$row_home" "$row_work"
expect_status 1
expect_last "$proof NO, nothing is mounted at $row_home"
if grep -q '^ran:' "$root/said"; then
  fault 'a step ran'
fi
expect_same_listing
end_row

new_row 'the steps start after the proof'
mkdir -- "$row_work/repo"
run_row bash "$script" sandbox "$row_home" "$row_work" \
  bash -c "$steps_with_stand_ins" bash "$script" "$row_home" "$row_work"
expect_status 0
if [[ ${row_said[0]-} != "$proof yes" || ${row_said[1]-} != 'ran: npm ci' ]]; then
  fault 'the output does not begin with the proof and then npm ci'
fi
end_row

# Reads a written table with the script's own reader. Arguments: the row's name, the home
# folder, the status, the last line, and the table's lines.
table_row() {
  local home=$2
  local status=$3
  local last=$4
  new_row "the mount table: $1"
  shift 4
  if (($# > 0)); then
    printf '%s\n' "$@" > "$row_dir/table"
  fi
  read_table "$home"
  expect_status "$status"
  expect_last "$last"
  end_row
}

read_table() {
  run_row bash -c 'source "$1"
    read_home_mounts "$2" "$3" &&
      printf "options %s, inside:%s\n" "$home_mount_options" "$(printf " [%s]" "${mounts_inside[@]}")"' \
    bash "$script" "$1" "$row_dir/table"
}

readonly table_root='36 25 8:48 / / rw,relatime - ext4 /dev/sdd rw'
readonly table_home='40 36 8:48 /home/u /home/u ro,relatime - ext4 /dev/sdd rw'
readonly table_work='41 40 8:48 /home/u/mythori-check /home/u/mythori-check rw,relatime - ext4 /dev/sdd rw'

table_row "the home and the run's folder" /home/u 0 \
  'options ro,relatime, inside: [/home/u/mythori-check]' \
  "$table_root" "$table_home" "$table_work"
table_row 'a space in the names' '/home/u v' 0 \
  'options ro,nosuid, inside: [/home/u\040v/a\040b]' \
  "$table_root" \
  '40 36 8:48 / /home/u\040v ro,nosuid shared:5 master:1 - ext4 /dev/sdd rw' \
  '41 40 0:31 / /home/u\040v/a\040b rw,relatime - tmpfs none rw'
table_row 'a folder beside the home whose name starts like it' /home/u 0 \
  'options ro,relatime, inside: [/home/u/mythori-check]' \
  "$table_root" "$table_home" "$table_work" \
  '42 36 0:30 / /home/u2 rw,nosuid - tmpfs none rw' \
  '43 42 0:31 / /home/u2/x rw,nosuid - tmpfs none rw'
table_row 'two mounts at the home, the read-only one last' /home/u 0 \
  'options ro,relatime, inside: [/home/u/mythori-check]' \
  "$table_root" '39 36 8:48 /home/u /home/u rw,relatime - ext4 /dev/sdd rw' \
  "$table_home" "$table_work"

new_row 'the mount table: the file is missing'
read_table /home/u
expect_status 1
expect_last_like '*: No such file or directory'
end_row

new_row 'the mount table: the file is empty'
: > "$row_dir/table"
read_table /home/u
expect_status 1
expect_last ''
end_row

# The list of the processes a run left. Runs a line of bash after the script's functions are
# defined; the line replaces scope_pids where the row is about what is made of its list.
run_sourced() {
  run_row bash -c 'source "$1"; '"$1" bash "$script"
}

new_row 'the list of processes: the scope has no cgroup'
run_sourced 'scope_pids ""'
expect_status 1
expect_last ''
end_row

new_row 'the list of processes: the cgroup does not exist'
run_sourced 'scope_pids /mythori-check-absent.scope'
expect_status 1
expect_last ''
end_row

new_row 'the list of processes: a list that could not be read fails the lines made of it'
run_sourced 'scope_pids() { return 1; }; scope_processes /any.scope'
expect_status 1
expect_last ''
end_row

# The number is above the largest pid Linux gives, so no process has it.
new_row 'the list of processes: a process that ended is still named'
run_sourced 'scope_pids() { echo 4194305; }; scope_processes /any.scope'
expect_status 0
expect_last '4194305 (ended before its command line was read)'
end_row

new_row 'the list of processes: a living process is named with its command line'
run_sourced 'scope_pids() { echo "$$"; }; echo "$$"; scope_processes /any.scope'
expect_status 0
expect_last_like "${row_said[0]-} *bash*"
end_row

# Runs a line of bash after the script's functions are defined and stand-ins for the scope and
# the install step are put in their place; $row_scope is the state of the scope, under a name
# that no function of the script has for a variable of its own. The cgroup does not exist, so
# the list of its processes cannot be read. A real run may be going on this machine: a stand-in
# that did not take the place of its function ends at the systemctl and sudo of the row, and
# the run's folder must lie in the row's.
run_with_scope_stand_ins() {
  run_row bash -c 'source "$1"
    systemctl() { echo "the row reached systemctl" >&2; exit 97; }
    sudo() { echo "the row reached sudo" >&2; exit 97; }
    [[ $WORK == "$2"/* ]] || exit 98
    scope_state() { echo "$row_scope"; }
    scope_cgroup() { echo /mythori-check-linux-test-no-such-cgroup; }
    stop_scope() { row_scope=inactive; }
    wait_for_inactive_scope() { :; }
    install_unit_state() { echo inactive; }
    '"$1" bash "$script" "$row_dir"
}

readonly unlisted='processes of mythori-check.scope, still active, that could not be listed'

new_row 'the cleanup names a list of processes it could not read'
run_with_scope_stand_ins 'row_scope=active; clean_up 0'
expect_status 1
expect_line "check-linux: processes left by the run: $unlisted"
expect_last 'check-linux: result: failed'
end_row

new_row 'the cleanup of a run that left nothing'
run_with_scope_stand_ins 'row_scope=inactive; clean_up 0'
expect_status 0
expect_line 'check-linux: processes left by the run: none'
expect_last 'check-linux: result: passed'
end_row

new_row 'a list of processes that could not be read after the kill'
run_with_scope_stand_ins 'row_scope=active; prove_no_processes ""'
expect_status 1
expect_last "check-linux: processes still running after the kill: $unlisted"
end_row

if ((failed_rows > 0)); then
  echo "check-linux test: FAILED ($failed_rows rows)"
  exit 1
fi
echo 'check-linux test: passed'
