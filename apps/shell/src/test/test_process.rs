use std::io::{BufRead, BufReader, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_ACCESS_RIGHTS, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, TerminateProcess,
    WaitForSingleObject,
};

// Gives the stand-in no console, so no console host of Windows joins a job beside it and the
// job's count holds the test's own processes only.
const DETACHED_PROCESS: u32 = 0x0000_0008;
// Starts nothing until a line comes on its input; then it starts a detached grandchild, prints its
// id, and both wait forever. Its input closing ends it, so a test that fails before its job holds
// it leaves no stand-in behind.
const STAND_IN: &str = "\
    const lines = require('readline').createInterface({ input: process.stdin });\
    lines.once('close', () => process.exit(1));\
    lines.once('line', () => {\
        const options = { detached: true, stdio: 'ignore' };\
        const grandchild = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options);\
        console.log(grandchild.pid);\
        setInterval(() => {}, 1000);\
    });";

pub fn start_stand_in() -> Child {
    Command::new("node")
        .args(["-e", STAND_IN])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .creation_flags(DETACHED_PROCESS)
        .spawn()
        .expect("node could not be started")
}

// Has the stand-in start its grandchild and gives a handle to it. Called once the job holds the
// stand-in, so that the job takes the grandchild in too.
pub fn start_grandchild(stand_in: &mut Child) -> OwnedHandle {
    let input = stand_in.stdin.as_mut().expect("the stand-in's input");
    input
        .write_all(b"start\n")
        .expect("the line could not be written to the stand-in");
    let output = stand_in.stdout.take().expect("the stand-in's output");
    let mut line = String::new();
    BufReader::new(output)
        .read_line(&mut line)
        .expect("the stand-in's output could not be read");
    let process_id = line
        .trim_end()
        .parse()
        .unwrap_or_else(|error| panic!("no process id in {line:?}: {error}"));
    open_process(process_id)
}

// Opened while the process lives. Windows gives its id to no other process while a handle is open,
// so what the handle tells later is told of this very process.
pub fn open_process(process_id: u32) -> OwnedHandle {
    open_with(process_id, PROCESS_SYNCHRONIZE)
}

pub fn has_ended_within(process: &OwnedHandle, limit: Duration) -> bool {
    let milliseconds = u32::try_from(limit.as_millis()).expect("the limit is too long");
    // SAFETY: the handle is borrowed, so it stays open through the wait.
    let outcome = unsafe { WaitForSingleObject(HANDLE(process.as_raw_handle()), milliseconds) };
    outcome == WAIT_OBJECT_0
}

// Ends a process from outside, as the task manager does.
pub fn end_process(process_id: u32, exit_code: u32) {
    let process = open_with(process_id, PROCESS_TERMINATE);
    // SAFETY: the handle is owned here, so it stays open through the call.
    unsafe { TerminateProcess(HANDLE(process.as_raw_handle()), exit_code) }
        .unwrap_or_else(|error| panic!("process {process_id} could not be ended: {error}"));
}

fn open_with(process_id: u32, access: PROCESS_ACCESS_RIGHTS) -> OwnedHandle {
    // SAFETY: the call takes numbers only and reads no memory of ours.
    let raw = unsafe { OpenProcess(access, false, process_id) }
        .unwrap_or_else(|error| panic!("process {process_id} could not be opened: {error}"));
    // SAFETY: the call above has just opened the handle, and nothing else owns or closes it.
    unsafe { OwnedHandle::from_raw_handle(raw.0) }
}
