use std::fmt;
use std::io::{self, Write};
use std::os::windows::io::AsHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;

use serde::Serialize;

use crate::system::job::KillOnCloseJob;
use crate::system::journal::Journal;
use crate::system::master_key::MasterKey;
use crate::system::output::{PortReport, follow_output};
use crate::tools::failure::{FailureCode, LaunchFailure};
use crate::tools::program::BackendProgram;
use crate::tools::token::launch_token;

pub const PROCESS_NOTE: &str = "the backend runs as process ";
pub const LISTENS_NOTE: &str = "the backend listens on port ";
pub const PORT_DEADLINE: Duration = Duration::from_secs(30);
// Keeps Windows from opening a console window for the backend beside the program's own window.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MISSING_PIPES: &str = "the backend's input or output pipe is missing";
const BAD_PORT_LINE: &str = "the backend's port line is malformed";

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendAddress {
    pub port: u16,
    pub token: String,
}

// Written by hand so that no debug print shows the token.
impl fmt::Debug for BackendAddress {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("BackendAddress")
            .field("port", &self.port)
            .finish_non_exhaustive()
    }
}

pub struct LaunchPlan<'a> {
    pub program: &'a BackendProgram,
    pub job: &'a KillOnCloseJob,
    pub journal: &'a Journal,
    pub window_origin: &'a str,
    pub master_key: &'a MasterKey,
    pub service_folder: &'a str,
    pub program_folder: &'a str,
    pub port_deadline: Duration,
}

#[derive(Debug)]
pub struct RunningBackend {
    pub address: BackendAddress,
    pub child: Child,
    pub stdin: ChildStdin,
}

// Why a launch stopped after the spawn. An exit is told with the backend's exit code, which is
// known only once the child has ended.
enum Halt {
    Exited,
    Failed(LaunchFailure),
}

pub fn launch(plan: &LaunchPlan<'_>) -> Result<RunningBackend, LaunchFailure> {
    let token = launch_token()
        .map_err(|error| launch_failure(FailureCode::Start, format!("no launch token: {error}")))?;
    let stderr = plan.journal.stdio().map_err(|error| {
        let detail = format!("the journal cannot take the backend's output: {error}");
        launch_failure(FailureCode::Journal, detail)
    })?;
    let mut child = spawn(plan.program, stderr).map_err(|error| {
        let detail = format!("the backend could not be started: {error}");
        launch_failure(FailureCode::Start, detail)
    })?;
    match start(plan, &mut child, &token) {
        Ok((port, stdin)) => Ok(RunningBackend {
            address: BackendAddress { port, token },
            child,
            stdin,
        }),
        Err(halt) => Err(end_after(halt, &mut child)),
    }
}

pub fn exit_detail(status: ExitStatus) -> String {
    match status.code() {
        Some(code) => format!("the backend exited with code {code}"),
        None => "the backend exited without a code".to_owned(),
    }
}

fn spawn(program: &BackendProgram, stderr: Stdio) -> io::Result<Child> {
    Command::new(&program.program)
        .args(&program.arguments)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(stderr)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
}

// The token and the master key go out only once the job holds the backend, so a backend that
// knows them always dies with the shell.
fn start(plan: &LaunchPlan<'_>, child: &mut Child, token: &str) -> Result<(u16, ChildStdin), Halt> {
    if let Err(error) = plan.job.hold(child.as_handle()) {
        // The job refuses a backend that has already exited; then its exit code tells why, and
        // the job is not at fault.
        let has_exited = matches!(child.try_wait(), Ok(Some(_)));
        if has_exited {
            return Err(Halt::Exited);
        }
        let detail = format!("the job did not take the backend: {error}");
        return Err(Halt::Failed(launch_failure(FailureCode::Job, detail)));
    }
    plan.journal.note(&format!("{PROCESS_NOTE}{}", child.id()));
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        let failure = launch_failure(FailureCode::Start, MISSING_PIPES.to_owned());
        return Err(Halt::Failed(failure));
    };
    // A line that cannot be written means the backend is gone; its exit code tells more than the
    // write's error.
    if write_launch_line(&mut stdin, token, plan).is_err() {
        return Err(Halt::Exited);
    }
    let journal = plan.journal.writer().map_err(|error| {
        let detail = format!("the journal cannot take the backend's output: {error}");
        Halt::Failed(launch_failure(FailureCode::Journal, detail))
    })?;
    let reports = follow_output(stdout, journal).map_err(|error| {
        let detail = format!("the backend's output cannot be read: {error}");
        Halt::Failed(launch_failure(FailureCode::Start, detail))
    })?;
    let port = match reports.recv_timeout(plan.port_deadline) {
        Ok(PortReport::Port(port)) => port,
        Ok(PortReport::BadPortLine) => {
            let failure = launch_failure(FailureCode::PortLine, BAD_PORT_LINE.to_owned());
            return Err(Halt::Failed(failure));
        }
        Ok(PortReport::Ended) | Err(RecvTimeoutError::Disconnected) => return Err(Halt::Exited),
        Err(RecvTimeoutError::Timeout) => {
            let seconds = plan.port_deadline.as_secs_f64();
            let detail = format!("the backend gave no port within {seconds} s");
            return Err(Halt::Failed(launch_failure(FailureCode::Silent, detail)));
        }
    };
    let is_running = matches!(child.try_wait(), Ok(None));
    if !is_running {
        return Err(Halt::Exited);
    }
    plan.journal.note(&format!("{LISTENS_NOTE}{port}"));
    Ok((port, stdin))
}

fn write_launch_line(stdin: &mut ChildStdin, token: &str, plan: &LaunchPlan<'_>) -> io::Result<()> {
    let line = serde_json::json!({
        "token": token,
        "windowOrigin": plan.window_origin,
        "masterKey": plan.master_key.to_text(),
        "serviceFolder": plan.service_folder,
        "programFolder": plan.program_folder,
    });
    stdin.write_all(format!("{line}\n").as_bytes())?;
    stdin.flush()
}

fn end_after(halt: Halt, child: &mut Child) -> LaunchFailure {
    match (halt, end_child(child)) {
        (Halt::Exited, Ok(status)) => launch_failure(FailureCode::Exited, exit_detail(status)),
        (Halt::Exited, Err(error)) => {
            let detail = format!("the backend's exit could not be read: {error}");
            launch_failure(FailureCode::Exited, detail)
        }
        (Halt::Failed(failure), Ok(_)) => failure,
        (Halt::Failed(mut failure), Err(error)) => {
            let ending = format!("; the backend could not be ended: {error}");
            failure.detail.push_str(&ending);
            failure
        }
    }
}

// Ends the child through its own handle. A child that ended by itself keeps its own exit code.
fn end_child(child: &mut Child) -> io::Result<ExitStatus> {
    if let Some(status) = child.try_wait()? {
        return Ok(status);
    }
    child.kill()?;
    child.wait()
}

fn launch_failure(code: FailureCode, detail: String) -> LaunchFailure {
    LaunchFailure { code, detail }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::Instant;

    use super::*;
    use crate::system::journal::JOURNAL_FILE;
    use crate::system::master_key::load_or_create;
    use crate::test::test_child::exit_within;
    use crate::test::test_folder::TestFolder;
    use crate::test::test_http::health_status;
    use crate::test::test_stand_in::NODE_LIMIT;
    use crate::test::test_wait::holds_within;
    use crate::tools::program::development_program;

    const WINDOW_ORIGIN: &str = "http://tauri.localhost";
    // Full paths with a backslash, a space and a letter outside ASCII, so that the line's JSON
    // escaping is tried; the backend's own reader takes them as they are.
    const SERVICE_FOLDER: &str = r"C:\Users\Zoë Ann\AppData\Local\app.mythori.desktop.debug";
    const PROGRAM_FOLDER: &str = r"C:\Program Files\Mythori 神話";
    const SILENCE_DEADLINE: Duration = Duration::from_millis(300);
    const END_LIMIT: Duration = Duration::from_secs(5);
    const STAND_IN_PORT: u16 = 49152;
    const OK: u16 = 200;
    const UNAUTHORIZED: u16 = 401;
    const CIPHER_FILE: &str = "service-key.cipher";
    const NOT_IN_ENVIRONMENT: &str = "stand-in: master key in the environment: no\n";
    const NOT_IN_COMMAND_LINE: &str = "stand-in: master key in the command line: no\n";

    fn stand_in(script: &str) -> BackendProgram {
        BackendProgram {
            program: PathBuf::from("node"),
            arguments: vec![OsString::from("-e"), OsString::from(script)],
        }
    }

    // The backend's own stand-in: it stores a service key encrypted with the master key of its
    // launch line in the file it is given, reads it back on a later start, and tells whether the
    // master key reached it by the environment or the command line.
    fn service_key_program(cipher: &Path) -> BackendProgram {
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("backend")
            .join("test")
            .join("master-key")
            .join("service-key-program.ts");
        BackendProgram {
            program: PathBuf::from("node"),
            arguments: vec![script.into_os_string(), cipher.as_os_str().to_owned()],
        }
    }

    // One start of the program's life, with a job of its own: the stand-in ends with its job.
    fn start_and_end(program: &BackendProgram, journal: &Journal, master_key: &MasterKey) {
        let job = new_job();
        let mut backend = launch_with(program, &job, journal, master_key, PORT_DEADLINE)
            .expect("the stand-in did not start");
        drop(job);
        assert!(
            ends_within(&mut backend.child, END_LIMIT),
            "the stand-in outlived its job"
        );
    }

    // Checked before any assertion that prints the journal.
    fn assert_holds_no_key(text: &str, key_texts: &[String]) {
        let holds_a_key = key_texts.iter().any(|key_text| text.contains(key_text));
        assert!(!holds_a_key, "the journal holds a master key");
    }

    fn launch_with(
        program: &BackendProgram,
        job: &KillOnCloseJob,
        journal: &Journal,
        master_key: &MasterKey,
        port_deadline: Duration,
    ) -> Result<RunningBackend, LaunchFailure> {
        launch(&LaunchPlan {
            program,
            job,
            journal,
            window_origin: WINDOW_ORIGIN,
            master_key,
            service_folder: SERVICE_FOLDER,
            program_folder: PROGRAM_FOLDER,
            port_deadline,
        })
    }

    fn journal_text(folder: &TestFolder) -> String {
        fs::read_to_string(folder.path().join(JOURNAL_FILE)).expect("the journal could not be read")
    }

    fn is_empty_within(job: &KillOnCloseJob, limit: Duration) -> bool {
        holds_within(limit, || {
            let count = job
                .active_processes()
                .expect("the job's processes could not be counted");
            count == 0
        })
    }

    fn ends_within(child: &mut Child, limit: Duration) -> bool {
        holds_within(limit, || {
            let status = child.try_wait().expect("the backend could not be polled");
            status.is_some()
        })
    }

    fn new_job() -> KillOnCloseJob {
        KillOnCloseJob::create().expect("the job could not be created")
    }

    fn open_journal(folder: &TestFolder) -> Journal {
        Journal::open(folder.path()).expect("the journal could not be opened")
    }

    fn load_master_key(folder: &TestFolder) -> MasterKey {
        load_or_create(folder.path()).expect("no master key")
    }

    #[test]
    fn the_real_entry_answers_only_with_its_token() {
        let folder = TestFolder::new();
        let job = new_job();
        let journal = open_journal(&folder);
        let master_key = load_master_key(&folder);

        let mut backend = launch_with(
            &development_program(),
            &job,
            &journal,
            &master_key,
            PORT_DEADLINE,
        )
        .expect("the backend did not start");

        let port = backend.address.port;
        let token = backend.address.token.clone();
        let with_token = health_status(port, Some(&token)).expect("no answer with the token");
        assert_eq!(with_token, OK);
        let without_token = health_status(port, None).expect("no answer without the token");
        assert_eq!(without_token, UNAUTHORIZED);
        let text = journal_text(&folder);
        // Checked before any assertion that prints the journal.
        let holds_master_key = text.contains(&master_key.to_text());
        assert!(!holds_master_key, "the journal holds the master key");
        assert!(
            text.contains(&format!("[shell] {LISTENS_NOTE}{port}\n")),
            "{text}"
        );
        assert!(
            text.contains(&format!("backend: listening on 127.0.0.1:{port}\n")),
            "{text}"
        );
        assert!(!text.contains(&token), "the journal holds the token");
        // Windows gives a console program started without a window a console host of its own,
        // which the backend starts and the job takes in too: the count was 2 in every run.
        let count = job
            .active_processes()
            .expect("the job's processes could not be counted");
        assert!(count >= 1, "the job holds {count} processes");

        // The backend's input is still open, so only the job can end it.
        drop(job);
        assert!(
            ends_within(&mut backend.child, END_LIMIT),
            "the backend outlived its job"
        );
    }

    // The stand-in tells the names of the line's fields, whether the key has its shape and the two
    // folders, so neither the key nor the token reaches the journal through it.
    #[test]
    fn the_launch_line_holds_the_token_the_origin_the_master_key_and_the_folders() {
        let folder = TestFolder::new();
        let job = new_job();
        let journal = open_journal(&folder);
        let master_key = load_master_key(&folder);
        let program = stand_in(
            "const lines = require('readline').createInterface({ input: process.stdin });\
             lines.once('line', (line) => {\
                 const fields = JSON.parse(line);\
                 const names = Object.keys(fields).sort().join(',');\
                 const isHex = /^[0-9a-f]{64}$/.test(fields.masterKey);\
                 process.stderr.write(`fields: ${names}\\n`);\
                 process.stderr.write(`master key of 64 lower-case hex: ${isHex}\\n`);\
                 process.stderr.write(`service folder: ${fields.serviceFolder}\\n`);\
                 process.stderr.write(`program folder: ${fields.programFolder}\\n`);\
                 process.stdout.write('MYTHORI_PORT=49152\\n');\
                 setInterval(() => {}, 1000);\
             });",
        );

        let mut backend = launch_with(&program, &job, &journal, &master_key, PORT_DEADLINE)
            .expect("the stand-in did not start");

        let text = journal_text(&folder);
        // Checked before any assertion that prints the journal.
        let holds_master_key = text.contains(&master_key.to_text());
        assert!(!holds_master_key, "the journal holds the master key");
        assert!(
            text.contains("fields: masterKey,programFolder,serviceFolder,token,windowOrigin\n"),
            "{text}"
        );
        assert!(
            text.contains("master key of 64 lower-case hex: true\n"),
            "{text}"
        );
        assert!(
            text.contains(&format!("service folder: {SERVICE_FOLDER}\n")),
            "{text}"
        );
        assert!(
            text.contains(&format!("program folder: {PROGRAM_FOLDER}\n")),
            "{text}"
        );

        drop(job);
        assert!(
            ends_within(&mut backend.child, END_LIMIT),
            "the stand-in outlived its job"
        );
    }

    #[test]
    fn a_service_key_stored_on_one_start_is_read_on_the_next() {
        let folder = TestFolder::new();
        let other_folder = TestFolder::new();
        let journal = open_journal(&folder);
        let program = service_key_program(&folder.path().join(CIPHER_FILE));
        let key_texts = [
            load_master_key(&folder).to_text(),
            load_master_key(&other_folder).to_text(),
        ];

        // Each start reads the key from its file again, as the program does at every launch.
        start_and_end(&program, &journal, &load_master_key(&folder));

        let first = journal_text(&folder);
        assert_holds_no_key(&first, &key_texts);
        assert!(first.contains("stand-in: service key stored\n"), "{first}");
        assert_eq!(first.matches(NOT_IN_ENVIRONMENT).count(), 1, "{first}");
        assert_eq!(first.matches(NOT_IN_COMMAND_LINE).count(), 1, "{first}");

        start_and_end(&program, &journal, &load_master_key(&folder));

        let second = journal_text(&folder);
        assert_holds_no_key(&second, &key_texts);
        assert!(second.contains("stand-in: service key read\n"), "{second}");
        assert_eq!(second.matches(NOT_IN_ENVIRONMENT).count(), 2, "{second}");
        assert_eq!(second.matches(NOT_IN_COMMAND_LINE).count(), 2, "{second}");

        start_and_end(&program, &journal, &load_master_key(&other_folder));

        let third = journal_text(&folder);
        assert_holds_no_key(&third, &key_texts);
        assert!(
            third.contains("stand-in: service key not read: not_authentic\n"),
            "{third}"
        );
    }

    #[test]
    fn stray_output_and_stderr_reach_the_journal() {
        let folder = TestFolder::new();
        let job = new_job();
        let journal = open_journal(&folder);
        let master_key = load_master_key(&folder);
        let program = stand_in(
            "process.stdout.write('a stray line\\n');\
             process.stderr.write('a line on stderr\\n');\
             process.stdout.write('MYTHORI_PORT=49152\\n');\
             setInterval(() => {}, 1000);",
        );

        let mut backend = launch_with(&program, &job, &journal, &master_key, PORT_DEADLINE)
            .expect("the stand-in did not start");

        assert_eq!(backend.address.port, STAND_IN_PORT);
        let text = journal_text(&folder);
        assert!(text.contains("a stray line\n"), "{text}");
        assert!(text.contains("a line on stderr\n"), "{text}");

        drop(job);
        assert!(
            ends_within(&mut backend.child, END_LIMIT),
            "the stand-in outlived its job"
        );
    }

    #[test]
    fn an_exit_before_the_port_is_exited_with_its_code() {
        let folder = TestFolder::new();
        let job = new_job();
        let journal = open_journal(&folder);
        let master_key = load_master_key(&folder);

        let program = stand_in("process.exit(3)");
        let failure = launch_with(&program, &job, &journal, &master_key, PORT_DEADLINE)
            .expect_err("a stand-in that exits started");

        assert_eq!(failure.code, FailureCode::Exited);
        assert!(failure.detail.contains("code 3"), "{}", failure.detail);
    }

    #[test]
    fn silence_is_silent_after_the_deadline_and_the_child_is_ended() {
        let folder = TestFolder::new();
        let job = new_job();
        let journal = open_journal(&folder);
        let master_key = load_master_key(&folder);
        let started = Instant::now();

        let program = stand_in("setInterval(() => {}, 1000)");
        let failure = launch_with(&program, &job, &journal, &master_key, SILENCE_DEADLINE)
            .expect_err("a silent stand-in started");

        assert_eq!(failure.code, FailureCode::Silent);
        assert_eq!(failure.detail, "the backend gave no port within 0.3 s");
        assert!(started.elapsed() >= SILENCE_DEADLINE);
        assert!(
            is_empty_within(&job, END_LIMIT),
            "the silent stand-in lives on"
        );
    }

    #[test]
    fn a_bad_port_line_is_a_port_line_failure_and_the_child_is_ended() {
        let folder = TestFolder::new();
        let job = new_job();
        let journal = open_journal(&folder);
        let master_key = load_master_key(&folder);

        let program =
            stand_in("process.stdout.write('MYTHORI_PORT=port\\n'); setInterval(() => {}, 1000);");
        let failure = launch_with(&program, &job, &journal, &master_key, PORT_DEADLINE)
            .expect_err("a stand-in with a bad port line started");

        assert_eq!(failure.code, FailureCode::PortLine);
        assert!(is_empty_within(&job, END_LIMIT), "the stand-in lives on");
    }

    // A backend can exit between its spawn and the job's hold. The test makes that certain: the
    // stand-in has exited before the launch's steps after the spawn run.
    #[test]
    fn a_backend_gone_before_the_job_takes_it_is_exited_with_its_code() {
        let folder = TestFolder::new();
        let job = new_job();
        let journal = open_journal(&folder);
        let master_key = load_master_key(&folder);
        let program = stand_in("process.exit(3)");
        let stderr = journal.stdio().expect("no stdio from the journal");
        let mut child = spawn(&program, stderr).expect("the stand-in did not start");
        let status = exit_within(&mut child, NODE_LIMIT).expect("the stand-in did not end");
        assert_eq!(status.code(), Some(3));
        let refusal = new_job().hold(child.as_handle());
        assert!(refusal.is_err(), "a job took a process that had exited");
        let plan = LaunchPlan {
            program: &program,
            job: &job,
            journal: &journal,
            window_origin: WINDOW_ORIGIN,
            master_key: &master_key,
            service_folder: SERVICE_FOLDER,
            program_folder: PROGRAM_FOLDER,
            port_deadline: PORT_DEADLINE,
        };

        let halt = start(&plan, &mut child, "token").expect_err("an exited stand-in started");
        let failure = end_after(halt, &mut child);

        assert_eq!(failure.code, FailureCode::Exited, "{}", failure.detail);
        assert!(failure.detail.contains("code 3"), "{}", failure.detail);
    }

    #[test]
    fn a_missing_program_is_a_start_failure_without_its_path() {
        let folder = TestFolder::new();
        let job = new_job();
        let journal = open_journal(&folder);
        let master_key = load_master_key(&folder);
        let missing = BackendProgram {
            program: folder.path().join("missing.exe"),
            arguments: Vec::new(),
        };

        let failure = launch_with(&missing, &job, &journal, &master_key, PORT_DEADLINE)
            .expect_err("a missing program started");

        assert_eq!(failure.code, FailureCode::Start);
        let folder_text = folder.path().display().to_string();
        assert!(!failure.detail.contains(&folder_text), "{}", failure.detail);
        assert!(
            failure.detail.contains("could not be started"),
            "{}",
            failure.detail
        );
    }
}
