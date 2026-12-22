use std::io::{BufRead, BufReader, Write};
use std::os::windows::io::OwnedHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::Duration;

use crate::test::test_process::open_process;

// For a Node child to start and do one thing on a loaded machine.
pub const NODE_LIMIT: Duration = Duration::from_secs(60);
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
    let line = line_within(output, NODE_LIMIT).unwrap_or_else(|reason| panic!("{reason}"));
    let process_id = line
        .trim_end()
        .parse()
        .unwrap_or_else(|error| panic!("no process id in {line:?}: {error}"));
    open_process(process_id)
}

// A read of a pipe has no limit, so it is made on a thread of its own. One that is given up on ends
// with the caller's job: every caller holds the stand-in in a job that is a local of its test, and
// the job's end closes every copy of the pipe's writing end. An output that closes in the middle
// of a line, with no newline, counts as closed before a line.
fn line_within(output: ChildStdout, limit: Duration) -> Result<String, String> {
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut line = String::new();
        let read = BufReader::new(output).read_line(&mut line);
        // After the limit nobody listens.
        let _ = sender.send(read.map(|_| line));
    });
    match receiver.recv_timeout(limit) {
        Ok(Ok(line)) if line.ends_with('\n') => Ok(line),
        Ok(Ok(_)) => Err("the stand-in's output closed before a line".to_owned()),
        Ok(Err(error)) => Err(format!("the stand-in's output could not be read: {error}")),
        Err(RecvTimeoutError::Timeout) => {
            Err(format!("the stand-in wrote no line within {limit:?}"))
        }
        Err(RecvTimeoutError::Disconnected) => {
            Err("the reader of the stand-in's output ended without a word".to_owned())
        }
    }
}

#[cfg(test)]
mod tests {
    use std::os::windows::io::AsHandle;

    use super::*;
    use crate::system::job::KillOnCloseJob;
    use crate::test::test_child::exit_within;

    // Load cannot make it too short: a stand-in that has not started yet is silent too.
    const SHORT_LIMIT: Duration = Duration::from_millis(300);

    fn held_stand_in() -> (KillOnCloseJob, Child, ChildStdout) {
        let job = KillOnCloseJob::create().expect("the job could not be created");
        let mut stand_in = start_stand_in();
        job.hold(stand_in.as_handle())
            .expect("the job did not take the stand-in");
        let output = stand_in.stdout.take().expect("the stand-in's output");
        (job, stand_in, output)
    }

    #[test]
    fn a_stand_in_that_writes_nothing_is_given_up_at_the_limit() {
        let (job, mut stand_in, output) = held_stand_in();

        let given_up = line_within(output, SHORT_LIMIT);

        let reason = given_up.expect_err("a silent stand-in gave a line");
        assert!(reason.contains("no line within"), "{reason}");
        let exit = stand_in
            .try_wait()
            .expect("the stand-in could not be polled");
        assert!(exit.is_none(), "the stand-in exited: {exit:?}");
        drop(job);
        let ended = exit_within(&mut stand_in, NODE_LIMIT);
        assert!(ended.is_ok(), "{ended:?}");
    }

    #[test]
    fn a_stand_in_that_ends_without_a_line_is_told_apart_from_the_limit() {
        let (_job, mut stand_in, output) = held_stand_in();
        // The end of its input ends the stand-in.
        drop(stand_in.stdin.take());

        let ended = line_within(output, NODE_LIMIT);

        let reason = ended.expect_err("a stand-in that was not asked gave a line");
        assert!(reason.contains("closed before a line"), "{reason}");
    }

    #[test]
    fn a_child_that_does_not_exit_is_ended_at_the_limit() {
        let mut stand_in = start_stand_in();

        let given_up = exit_within(&mut stand_in, SHORT_LIMIT);

        let reason = given_up.expect_err("a stand-in that waits forever exited");
        assert!(reason.contains("did not exit within"), "{reason}");
        // It is in no job and its input is open, so only the kill can have ended it.
        let ended = exit_within(&mut stand_in, NODE_LIMIT);
        assert!(ended.is_ok(), "{ended:?}");
    }
}
