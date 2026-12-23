use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::time::Duration;

use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_ACCESS_RIGHTS, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, TerminateProcess,
    WaitForSingleObject,
};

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
