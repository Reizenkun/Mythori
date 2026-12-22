use std::io::{BufRead, BufReader, Write};
use std::os::windows::io::OwnedHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, Command, Stdio};

use crate::test::test_process::open_process;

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
