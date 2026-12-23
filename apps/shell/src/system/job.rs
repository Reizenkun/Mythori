use std::ffi::c_void;
use std::io;
use std::os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
use std::ptr;

use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
    QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
};
use windows::core::PCWSTR;

// Both structures are a few dozen bytes, so their sizes fit the u32 the calls take.
const LIMITS_BYTES: u32 = size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
const ACCOUNTING_BYTES: u32 = size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32;

// Closing the handle ends every process in the job. Windows closes it when the shell dies in any
// way, so the backend and all it started go down with the shell.
#[derive(Debug)]
pub struct KillOnCloseJob {
    handle: OwnedHandle,
}

impl KillOnCloseJob {
    // No child inherits the handle: one that held it would keep the job open after the shell. No
    // breakaway flag is set, so everything a held process starts stays in the job.
    pub fn create() -> io::Result<Self> {
        // SAFETY: no attributes and no name are passed, so the call reads no memory of ours.
        let raw = unsafe { CreateJobObjectW(None, PCWSTR::null()) }?;
        // SAFETY: the call above has just opened the handle, and nothing else owns or closes it.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw.0) };
        let job = Self { handle };
        job.set_kill_on_close()?;
        Ok(job)
    }

    pub fn hold(&self, process: BorrowedHandle<'_>) -> io::Result<()> {
        let process = HANDLE(process.as_raw_handle());
        // SAFETY: the job's handle is owned by self and the process's is borrowed, so both stay
        // open through the call.
        unsafe { AssignProcessToJobObject(self.raw(), process) }?;
        Ok(())
    }

    pub fn active_processes(&self) -> io::Result<u32> {
        let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        let buffer = ptr::from_mut(&mut accounting).cast::<c_void>();
        // SAFETY: the buffer is `accounting`, alive through the call, and the size passed is its own.
        unsafe {
            QueryInformationJobObject(
                Some(self.raw()),
                JobObjectBasicAccountingInformation,
                buffer,
                ACCOUNTING_BYTES,
                None,
            )
        }?;
        Ok(accounting.ActiveProcesses)
    }

    // Windows only begins to end the processes here. Some may still be ending when the call
    // returns, so whether they are gone is read from the count afterwards.
    pub fn end_all(&self, exit_code: u32) -> io::Result<()> {
        // SAFETY: the job's handle is owned by self, so it stays open through the call.
        unsafe { TerminateJobObject(self.raw(), exit_code) }?;
        Ok(())
    }

    fn set_kill_on_close(&self) -> io::Result<()> {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let buffer = ptr::from_ref(&limits).cast::<c_void>();
        // SAFETY: the buffer is `limits`, alive through the call, and the size passed is its own.
        unsafe {
            SetInformationJobObject(
                self.raw(),
                JobObjectExtendedLimitInformation,
                buffer,
                LIMITS_BYTES,
            )
        }?;
        Ok(())
    }

    fn raw(&self) -> HANDLE {
        HANDLE(self.handle.as_raw_handle())
    }
}

#[cfg(test)]
mod tests {
    use std::os::windows::io::AsHandle;
    use std::time::Duration;

    use super::*;
    use crate::test::test_process::has_ended_within;
    use crate::test::test_stand_in::{start_grandchild, start_stand_in};
    use crate::test::test_wait::holds_within;

    const END_LIMIT: Duration = Duration::from_secs(5);
    const EXIT_CODE: u32 = 7;

    fn count(job: &KillOnCloseJob) -> u32 {
        job.active_processes()
            .expect("the job's processes could not be counted")
    }

    #[test]
    fn a_held_process_is_counted_and_ends_when_the_job_is_dropped() {
        let job = KillOnCloseJob::create().expect("the job could not be created");
        let mut stand_in = start_stand_in();
        job.hold(stand_in.as_handle())
            .expect("the job did not take the stand-in");
        assert_eq!(count(&job), 1);

        drop(job);

        // The stand-in's input stays open, so only the job can have ended it.
        let has_ended = holds_within(END_LIMIT, || {
            let status = stand_in
                .try_wait()
                .expect("the stand-in could not be polled");
            status.is_some()
        });
        assert!(has_ended, "the stand-in outlived its job");
    }

    #[test]
    fn a_detached_grandchild_ends_when_the_job_is_dropped() {
        let outer = KillOnCloseJob::create().expect("the outer job could not be created");
        let mut stand_in = start_stand_in();
        outer
            .hold(stand_in.as_handle())
            .expect("the outer job did not take the stand-in");
        let inner = KillOnCloseJob::create().expect("the inner job could not be created");
        inner
            .hold(stand_in.as_handle())
            .expect("the inner job did not take the stand-in");
        start_grandchild(&mut stand_in);
        assert_eq!(count(&outer), 2);

        drop(inner);

        let is_empty = holds_within(END_LIMIT, || count(&outer) == 0);
        assert!(is_empty, "{} processes outlived the job", count(&outer));
    }

    #[test]
    fn end_all_ends_the_whole_tree_with_its_exit_code() {
        let job = KillOnCloseJob::create().expect("the job could not be created");
        let mut stand_in = start_stand_in();
        job.hold(stand_in.as_handle())
            .expect("the job did not take the stand-in");
        let grandchild = start_grandchild(&mut stand_in);
        assert_eq!(count(&job), 2);

        job.end_all(EXIT_CODE)
            .expect("the job did not end its processes");

        let is_empty = holds_within(END_LIMIT, || count(&job) == 0);
        assert!(is_empty, "{} processes are left", count(&job));
        let status = stand_in
            .wait()
            .expect("the stand-in's exit could not be read");
        assert_eq!(status.code(), Some(EXIT_CODE.cast_signed()));
        assert!(
            has_ended_within(&grandchild, END_LIMIT),
            "the grandchild lives on"
        );
    }

    #[test]
    fn end_all_on_an_empty_job_succeeds() {
        let job = KillOnCloseJob::create().expect("the job could not be created");

        let ended = job.end_all(EXIT_CODE);

        assert!(ended.is_ok(), "{ended:?}");
    }
}
