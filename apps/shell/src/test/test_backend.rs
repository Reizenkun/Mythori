use std::ffi::OsString;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use crate::system::backend::LaunchParts;
use crate::system::journal::{JOURNAL_FILE, Journal};
use crate::system::master_key::load_or_create;
use crate::test::test_wait::holds_within;
use crate::tools::program::BackendProgram;

pub const HELPER_NOTE: &str = "stand-in: the helper runs as process ";
pub const EXIT_WITHOUT_PORT: i32 = 3;
const NOTE_LIMIT: Duration = Duration::from_secs(60);

// The backend's stand-in. It gives a port at once, exits with code 0 on the stop line and with
// code 9 when its input ends without it. The fields of its plan, a JSON object, change that. It
// waits for a line of its input or for a file of the test's folder, named in the plan, never for a
// time:
//   helper       starts a process of its own, which runs until this file is there. It starts on the
//                input's first line: the shell writes that one, the launch line, only once the job
//                holds the stand-in, so the job takes the helper in too
//   portAfter    gives the port once this file is there
//   exitAfter    exits with EXIT_WITHOUT_PORT once this file is there
//   stopCode     the exit code on the stop line; null: ignores the line
//   stopAfter    exits on the stop line only once this file is there
const STAND_IN: &str = "\
    const { existsSync } = require('fs');\
    const plan = JSON.parse(process.argv[1]);\
    const inFolder = (file) => require('path').join(process.argv[2], file);\
    const once = (file, act) => {\
        if (file === undefined) return act();\
        const poll = setInterval(() => {\
            if (!existsSync(inFolder(file))) return;\
            clearInterval(poll);\
            act();\
        }, 20);\
    };\
    const lines = require('readline').createInterface({ input: process.stdin });\
    if (plan.helper !== undefined) lines.once('line', () => {\
        const script = 'setInterval(() => { if (require(`fs`).existsSync(process.argv[1])) process.exit(0); }, 20)';\
        const options = { detached: true, stdio: 'ignore' };\
        const helper = require('child_process').spawn(process.execPath, ['-e', script, inFolder(plan.helper)], options);\
        process.stderr.write(`stand-in: the helper runs as process ${helper.pid}\\n`);\
    });\
    lines.on('close', () => process.exit(9));\
    lines.on('line', (line) => {\
        if (line !== 'stop' || plan.stopCode === null) return;\
        once(plan.stopAfter, () => process.exit(plan.stopCode ?? 0));\
    });\
    if (plan.exitAfter !== undefined) once(plan.exitAfter, () => process.exit(3));\
    once(plan.portAfter, () => process.stdout.write('MYTHORI_PORT=49152\\n'));";

pub fn stand_in_parts(folder: &Path, plan: &Value) -> LaunchParts {
    let mut arguments = ["-e", STAND_IN, &plan.to_string()]
        .map(OsString::from)
        .to_vec();
    arguments.push(folder.into());
    LaunchParts {
        program: BackendProgram {
            program: PathBuf::from("node"),
            arguments,
        },
        journal: Arc::new(Journal::open(folder).expect("the journal could not be opened")),
        window_origin: "http://tauri.localhost".to_owned(),
        master_key: load_or_create(folder).expect("no master key"),
        service_folder: r"C:\service".to_owned(),
        program_folder: r"C:\program".to_owned(),
    }
}

// Empty until a start has opened the journal.
pub fn journal_text(folder: &Path) -> String {
    match fs::read_to_string(folder.join(JOURNAL_FILE)) {
        Ok(text) => text,
        Err(error) if error.kind() == ErrorKind::NotFound => String::new(),
        Err(error) => panic!("the journal could not be read: {error}"),
    }
}

// Waits for the note and gives the process id at the end of its last line.
pub fn noted_process(folder: &Path, note: &str) -> u32 {
    let mut process_id = None;
    let is_noted = holds_within(NOTE_LIMIT, || {
        let text = journal_text(folder);
        let last = text
            .rsplit_once(note)
            .and_then(|(_, rest)| rest.split_once('\n'));
        process_id = last.and_then(|(id, _)| id.parse().ok());
        process_id.is_some()
    });
    assert!(is_noted, "no {note:?} in:\n{}", journal_text(folder));
    process_id.expect("a process id that was noted")
}
