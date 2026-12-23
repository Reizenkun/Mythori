// The whole program, started as a user starts it. In one test its backend listens, its window opens,
// a second start gives way to it, killing it takes down everything it started, and a start after
// the kill takes the master key the first start stored. In another its window is closed, brought
// back by a second start and closed again. In the third it runs a real PostgreSQL, which has to
// stop in order with the window and to be gone after a killed backend. The tests take turns,
// because the program of one would meet another's through the single instance. With the bridge
// feature the program refuses to start without its overlay, so the file holds no test then.
#![cfg(all(debug_assertions, not(feature = "dev-bridge")))]

#[path = "../src/test/test_folder.rs"]
mod test_folder;
#[path = "../src/test/test_http.rs"]
mod test_http;
#[path = "../src/test/test_process.rs"]
mod test_process;
#[path = "../src/test/test_wait.rs"]
mod test_wait;

use std::fs;
use std::io;
use std::net::TcpStream;
use std::os::windows::io::{BorrowedHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use mythori_launch::system::backend::{
    Backend, LaunchParts, Limits, STOP_ASKED_NOTE, STOP_LIMIT, STOPPED_IN_ORDER_NOTE, StopOutcome,
};
use mythori_launch::system::job::KillOnCloseJob;
use mythori_launch::system::journal::{
    JOURNAL_FILE, Journal, LOGS_FOLDER, SERVICE_FOLDER_VARIABLE,
};
use mythori_launch::system::launch::{BackendAddress, LISTENS_NOTE, PROCESS_NOTE};
use mythori_launch::system::master_key::{MASTER_KEY_FILE, load_or_create};
use mythori_launch::tools::program::development_program;
use serde_json::{Value, json};
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::Threading::GetCurrentProcess;
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, PostMessageW, SW_MINIMIZE,
    ShowWindowAsync, WM_CLOSE,
};
use windows::core::{PCWSTR, w};

use test_folder::TestFolder;
use test_http::{health_status, request};
use test_process::{end_process, has_ended_within, open_process};
use test_wait::holds_within;

const PROGRAM: &str = env!("CARGO_BIN_EXE_mythori-shell");
const WEBVIEW_FOLDER_VARIABLE: &str = "WEBVIEW2_USER_DATA_FOLDER";
const LOOPBACK_HOST: &str = "127.0.0.1";
const LISTENS_LIMIT: Duration = Duration::from_secs(60);
const WINDOW_LIMIT: Duration = Duration::from_secs(30);
// The waits before a second copy is handled, for the hidden window and for that copy, sum to 25 s:
// inside STOP_LIMIT, in which it must land.
const HIDE_LIMIT: Duration = Duration::from_secs(10);
const SECOND_COPY_LIMIT: Duration = Duration::from_secs(15);
const RESTORE_LIMIT: Duration = Duration::from_secs(5);
const RESTART_LIMIT: Duration = Duration::from_secs(120);
// The shell's own waits before it exits, the backend's stop and then 20 s for its tree's end, and
// 30 s more for a busy machine.
const EXIT_LIMIT: Duration = STOP_LIMIT.saturating_add(Duration::from_secs(50));
const TREE_END_LIMIT: Duration = Duration::from_secs(10);
// The window's own processes leave by themselves after the program: in 0.15 s on an idle machine,
// in up to 23 s beside one busy loop for each logical processor.
const ALONE_LIMIT: Duration = Duration::from_secs(90);
// The folder's check, initdb, the server's start and the migrations. The backend's own patience with
// a server is 184 s.
const DATABASE_LIMIT: Duration = Duration::from_secs(200);
const LOCK_FILE_LIMIT: Duration = Duration::from_secs(10);
// For one Node process to start and write a file.
const LEFT_BEHIND_LIMIT: Duration = Duration::from_secs(60);
// The shell gives itself 10 s for the end of a tree. The rest is for it to notice the exit.
const LEFTOVER_END_LIMIT: Duration = Duration::from_secs(60);
const DEATH_TOLD_LIMIT: Duration = Duration::from_secs(30);
// For a program whose backend is gone already: there is nothing left to stop.
const IDLE_EXIT_LIMIT: Duration = Duration::from_secs(15);
const POLL_PAUSE: Duration = Duration::from_millis(20);
const ASK_PAUSE: Duration = Duration::from_millis(100);
const OK: u16 = 200;
const UNAUTHORIZED: u16 = 401;
const KILLED: u32 = 77;
const LOCATION_PATH: &str = "/api/location";
const BACKEND_IN_ORDER_LINE: &str = "backend: stopped in order";
// PostgreSQL's own lines. At its start it says of the stop before it one of the last two.
const READY_LINE: &str = "database system is ready to accept connections";
const SHUT_DOWN_LINE: &str = "database system was shut down at";
const RECOVERY_LINE: &str = "automatic recovery in progress";
const HOLD_VARIABLE: &str = "HOLD_EXIT_UNTIL";
// Loaded into the backend before its own code. Its exit waits until the marker file is there, so
// the backend's stop stays open for as long as the test needs, whether or not the backend knows
// the stop line; the shell's own limit still ends it.
const HOLD_EXIT: &str = "\
const { existsSync } = require('node:fs');
const exit = process.exit.bind(process);
let isExiting = false;
process.exit = (code) => {
  if (isExiting) return;
  isExiting = true;
  const leave = () => {
    if (existsSync(process.env.HOLD_EXIT_UNTIL)) exit(code);
  };
  leave();
  setInterval(leave, 50);
};
";
const WHEN_VARIABLE: &str = "LEAVE_BEHIND_WHEN";
const LEFT_VARIABLE: &str = "LEFT_BEHIND_FILE";
// Loaded into the backend before its own code. Once the first file is there, the backend starts
// one detached process that never leaves by itself; that process writes its own id into the
// second file when its timer is set. The test makes the first file only after the backend
// listens, when the shell's job has long held the backend, so the process is born inside that
// job. Node's own job does not take a detached child, so it outlives a killed backend until the
// shell ends it. It gets no NODE_OPTIONS, so it does not load this script itself.
const LEAVE_BEHIND: &str = "\
const { existsSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { isMainThread } = require('node:worker_threads');
const stay = `setInterval(() => {}, 1000); require('node:fs').writeFileSync(process.argv[1], String(process.pid));`;
if (isMainThread) {
  const timer = setInterval(() => {
    if (!existsSync(process.env.LEAVE_BEHIND_WHEN)) return;
    clearInterval(timer);
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const options = { detached: true, stdio: 'ignore', env };
    spawn(process.execPath, ['-e', stay, process.env.LEFT_BEHIND_FILE], options).unref();
  }, 50);
  timer.unref();
}
";

static TURN: Mutex<()> = Mutex::new(());
// Closing the job would end the test process too, and a static is never dropped: its handle stays
// open until the process exits. Then Windows closes it and ends whatever a failed test left running.
static OWN_JOB: OnceLock<KillOnCloseJob> = OnceLock::new();

#[test]
fn the_program_starts_once_and_takes_its_tree_down_when_killed() {
    let _turn = take_turn();
    let job = own_job();
    let folder = TestFolder::new();
    let service = folder.path().join("service");
    let webview = folder.path().join("webview");
    let journal = service.join(LOGS_FOLDER).join(JOURNAL_FILE);

    let mut first = start_program(&service, &webview, &[]);
    let port = wait_for_port(&mut first, &journal, 1, LISTENS_LIMIT);
    assert_answers(port);

    let window = wait_for_window(first.child.id());
    minimize(window);
    let is_minimized = holds_within(WINDOW_LIMIT, || is_iconic(window));
    assert!(is_minimized, "the window did not minimise");

    let mut second = start_program(&service, &webview, &[]);
    let second_status = wait_for_exit(&mut second, SECOND_COPY_LIMIT);
    assert_eq!(
        second_status.code(),
        Some(0),
        "the second copy did not give way"
    );
    let is_restored = holds_within(RESTORE_LIMIT, || !is_iconic(window));
    assert!(
        is_restored,
        "the second start did not bring the window back"
    );
    let ports = listening_ports(&read_journal(&journal));
    assert_eq!(
        ports,
        [port],
        "the journal does not hold one listening line"
    );

    first.child.kill().expect("the program could not be killed");
    assert_alone(job);
    assert_closed(port);

    let key_file = service.join(MASTER_KEY_FILE);
    let stored = fs::read(&key_file).expect("the first start stored no master key");
    let mut restarted = start_program(&service, &webview, &[]);
    wait_for_port(&mut restarted, &journal, 2, LISTENS_LIMIT);
    let is_unchanged = fs::read(&key_file).expect("the master key could not be read") == stored;
    assert!(is_unchanged, "the restart changed the stored master key");
    let key_text = load_or_create(&service)
        .expect("the stored master key could not be opened")
        .to_text();
    let holds_key = read_journal(&journal).contains(&key_text);
    assert!(!holds_key, "the journal holds the master key");

    restarted
        .child
        .kill()
        .expect("the restarted program could not be killed");
    assert_alone(job);

    // The folder's removal fails the test, naming the folder, when anything still holds it.
    drop(folder);
}

#[test]
fn closing_the_window_stops_the_backend_and_a_second_start_brings_both_back() {
    let _turn = take_turn();
    let job = own_job();
    let folder = TestFolder::new();
    let service = folder.path().join("service");
    let webview = folder.path().join("webview");
    let journal = service.join(LOGS_FOLDER).join(JOURNAL_FILE);
    let marker = folder.path().join("exit-now");
    let hold = hold_exit_until(&marker, folder.path());

    let mut program = start_program(&service, &webview, &hold);
    let first_port = wait_for_port(&mut program, &journal, 1, LISTENS_LIMIT);
    assert_answers(first_port);
    let window = wait_for_window(program.child.id());
    assert_visible(window, WINDOW_LIMIT);

    post_close(window);
    let is_held = holds_within(HIDE_LIMIT, || {
        !is_visible(window) && read_journal(&journal).contains(STOP_ASKED_NOTE)
    });
    let is_seen = is_visible(window);
    let text = read_journal(&journal);
    assert!(is_held, "after the close, visible: {is_seen}:\n{text}");
    assert_runs(&mut program);

    let mut second = start_program(&service, &webview, &hold);
    let second_status = wait_for_exit(&mut second, SECOND_COPY_LIMIT);
    assert_eq!(second_status.code(), Some(0), "it did not give way");
    assert_visible(window, RESTORE_LIMIT);
    assert_runs(&mut program);

    fs::write(&marker, b"").expect("the marker could not be made");
    let second_port = wait_for_port(&mut program, &journal, 2, RESTART_LIMIT);
    // The system may give the second backend the port the first one has freed. One port has one
    // listener, so the first is closed then too.
    if second_port != first_port {
        assert_closed(first_port);
    }
    assert_answers(second_port);
    assert_visible(window, Duration::ZERO);
    assert_runs(&mut program);

    let mark = read_journal(&journal).len();
    post_close(window);
    let status = wait_for_exit(&mut program, EXIT_LIMIT);
    assert_eq!(status.code(), Some(0), "the closed program did not succeed");
    assert_stop_told(&read_journal(&journal)[mark..]);
    assert_alone(job);
    assert_closed(second_port);

    // The folder's removal fails the test, naming the folder, when anything still holds it.
    drop(folder);
}

#[test]
fn closing_the_window_stops_the_backend_and_its_database_in_order() {
    let _turn = take_turn();
    let job = own_job();
    let folder = TestFolder::new();
    let places = Places::in_folder(folder.path());
    record_data_folder(&places);
    assert_alone(job);

    DatabaseRun::start(&places, &[]).close_in_order(job);

    let when = folder.path().join("leave-behind.when");
    let left_file = folder.path().join("left-behind.txt");
    let behind = leave_behind(&when, &left_file, folder.path());
    let mut second = DatabaseRun::start(&places, &behind);
    let text = second.told();
    assert!(
        text.contains(SHUT_DOWN_LINE),
        "no {SHUT_DOWN_LINE:?}:\n{text}"
    );
    assert!(!text.contains(RECOVERY_LINE), "{RECOVERY_LINE:?}:\n{text}");

    fs::write(&when, b"").expect("the file the backend waits for could not be made");
    let left = open_first_line(&left_file, LEFT_BEHIND_LIMIT);
    let has_left = has_ended_within(&left, Duration::ZERO);
    assert!(
        !has_left,
        "the process the backend left behind ended before the kill"
    );

    end_process(second.backend_process(), KILLED);
    let is_ended = has_ended_within(&left, LEFTOVER_END_LIMIT);
    assert!(
        is_ended,
        "what the killed backend left lives on after {LEFTOVER_END_LIMIT:?}:\n{}",
        second.told()
    );
    second.assert_death_told();
    let is_gone = has_ended_within(&second.server, TREE_END_LIMIT);
    assert!(is_gone, "PostgreSQL outlived its killed backend");
    assert_runs(&mut second.program);
    assert_visible(second.window, Duration::ZERO);
    post_close(second.window);
    let status = wait_for_exit(&mut second.program, IDLE_EXIT_LIMIT);
    assert_eq!(status.code(), Some(0), "the closed program did not succeed");
    assert_alone(job);

    // No stop in order came before this start, so the line that was missing above has to be here.
    let third = DatabaseRun::start(&places, &[]);
    let text = third.told();
    assert!(
        text.contains(RECOVERY_LINE),
        "no {RECOVERY_LINE:?}:\n{text}"
    );
    third.close_in_order(job);

    // The folder's removal fails the test, naming the folder, when anything still holds it.
    drop(folder);
}

struct Places {
    service: PathBuf,
    webview: PathBuf,
    program: PathBuf,
    data: PathBuf,
    journal: PathBuf,
}

impl Places {
    fn in_folder(folder: &Path) -> Self {
        let service = folder.join("service");
        Self {
            journal: service.join(LOGS_FOLDER).join(JOURNAL_FILE),
            service,
            webview: folder.join("webview"),
            program: folder.join("program"),
            data: folder.join("data"),
        }
    }

    fn lock_file(&self) -> PathBuf {
        self.data.join("pg").join("postmaster.pid")
    }
}

// Chooses the data folder over the backend's own route, as the window will: the program itself
// hands its token to nobody. The backend is stopped before anything is judged, so that a failure
// leaves none of it in the job.
fn record_data_folder(places: &Places) {
    let service = places.service.clone();
    let program = places.program.clone();
    let prepare = move || {
        let journal = Journal::open(&service.join(LOGS_FOLDER));
        Ok(LaunchParts {
            program: development_program(),
            journal: Arc::new(journal.expect("the journal could not be opened")),
            window_origin: "http://tauri.localhost".to_owned(),
            master_key: load_or_create(&service).expect("no master key"),
            service_folder: service.display().to_string(),
            program_folder: program.display().to_string(),
        })
    };
    let limits = Limits {
        port: LISTENS_LIMIT,
        ..Limits::default()
    };
    let backend = Backend::new(Box::new(prepare), limits);
    backend.start().expect("the start was refused");
    let address = backend.address().map_err(|failure| failure.detail);
    let recorded = address.and_then(|address| choose_folder(&address, &places.data));
    let outcome = backend.stop();
    let text = read_journal(&places.journal);
    assert_eq!(recorded, Ok(()), "{text}");
    assert_eq!(outcome, StopOutcome::InOrder, "{text}");
}

// Returns once the database in the folder is ready.
fn choose_folder(address: &BackendAddress, folder: &Path) -> Result<(), String> {
    let choice = json!({ "folder": folder }).to_string();
    let deadline = Instant::now() + DATABASE_LIMIT;
    let mut location = ask_location(address, "POST", &choice)?;
    while location["state"] == "opening" && Instant::now() < deadline {
        thread::sleep(ASK_PAUSE);
        location = ask_location(address, "GET", "")?;
    }
    if location["state"] == "ready" {
        return Ok(());
    }
    Err(format!("the database is not ready: {location}"))
}

fn ask_location(address: &BackendAddress, method: &str, body: &str) -> Result<Value, String> {
    let token = Some(address.token.as_str());
    let (status, answer) = request(address.port, token, method, LOCATION_PATH, body)
        .map_err(|error| format!("{method} was not answered: {error}"))?;
    if status != OK {
        return Err(format!("{method} was answered with {status}: {answer}"));
    }
    serde_json::from_str(&answer).map_err(|error| format!("{method}: {error}: {answer}"))
}

// One start of the program over a data folder that is recorded, with its PostgreSQL ready.
struct DatabaseRun<'a> {
    program: Program,
    window: HWND,
    server: OwnedHandle,
    places: &'a Places,
    // The journal's length before the start: what is read after it is of this start alone.
    mark: usize,
}

impl<'a> DatabaseRun<'a> {
    fn start(places: &'a Places, variables: &[(&str, String)]) -> Self {
        let text = read_journal(&places.journal);
        let mark = text.len();
        let listening_line = listening_ports(&text).len() + 1;
        let mut program = start_program(&places.service, &places.webview, variables);
        wait_for_port(&mut program, &places.journal, listening_line, LISTENS_LIMIT);
        wait_for_database(&mut program, &places.journal, mark);
        let window = wait_for_window(program.child.id());
        assert_visible(window, WINDOW_LIMIT);
        Self {
            program,
            window,
            server: open_first_line(&places.lock_file(), LOCK_FILE_LIMIT),
            places,
            mark,
        }
    }

    fn told(&self) -> String {
        read_journal(&self.places.journal).split_off(self.mark)
    }

    fn backend_process(&self) -> u32 {
        let text = self.told();
        let line = text
            .lines()
            .rev()
            .find_map(|line| line.split_once(PROCESS_NOTE));
        let (_, process_id) = line.unwrap_or_else(|| panic!("no process note in:\n{text}"));
        process_id.parse().expect("a process note without a number")
    }

    // The process left behind is always there at the shell's count, so the note is certain. It is
    // the shell's own word that it counted the tree, ended it and saw its job empty.
    fn assert_death_told(&self) {
        let exit = format!("the backend exited with code {KILLED}");
        let tree = "the backend's process tree: processes left and ended: ";
        let is_told = holds_within(DEATH_TOLD_LIMIT, || {
            let text = self.told();
            text.split_once(&exit)
                .is_some_and(|(_, after)| after.contains(tree))
        });
        assert!(is_told, "the backend's death is not in:\n{}", self.told());
    }

    fn close_in_order(mut self, job: &KillOnCloseJob) {
        post_close(self.window);
        let status = wait_for_exit(&mut self.program, EXIT_LIMIT);
        let text = self.told();
        assert_eq!(status.code(), Some(0), "the closed program did not succeed");
        for line in [STOPPED_IN_ORDER_NOTE, BACKEND_IN_ORDER_LINE] {
            assert!(text.contains(line), "no {line:?} in:\n{text}");
        }
        assert_alone(job);
        let is_gone = has_ended_within(&self.server, TREE_END_LIMIT);
        assert!(is_gone, "PostgreSQL outlived the program");
        let is_locked = self.places.lock_file().try_exists();
        let is_locked = is_locked.expect("PostgreSQL's lock file could not be looked for");
        assert!(!is_locked, "PostgreSQL left its lock file:\n{text}");
    }
}

fn wait_for_database(program: &mut Program, journal: &Path, mark: usize) {
    let is_ready = holds_within(DATABASE_LIMIT, || {
        assert_runs(program);
        read_journal(journal)[mark..].contains(READY_LINE)
    });
    let text = read_journal(journal).split_off(mark);
    assert!(
        is_ready,
        "no {READY_LINE:?} within {DATABASE_LIMIT:?}:\n{text}"
    );
}

// Opens the process whose id is the file's first line. The file may not be there yet, and a read
// can fail for a moment while its owner writes it.
fn open_first_line(file: &Path, limit: Duration) -> OwnedHandle {
    let mut process_id = None;
    let is_read = holds_within(limit, || {
        let text = fs::read_to_string(file).unwrap_or_default();
        process_id = text
            .lines()
            .next()
            .and_then(|line| line.trim().parse().ok());
        process_id.is_some()
    });
    let name = file.display();
    assert!(is_read, "{name} names no process within {limit:?}");
    open_process(process_id.expect("a process id that was read"))
}

// A test that failed keeps no other from its turn.
fn take_turn() -> MutexGuard<'static, ()> {
    TURN.lock().unwrap_or_else(PoisonError::into_inner)
}

// The job of this process, with nothing in it but the process itself.
fn own_job() -> &'static KillOnCloseJob {
    let job = OWN_JOB.get_or_init(join_own_job);
    assert_alone(job);
    job
}

// The program and all it starts land in the test's own job, where the test counts them.
fn join_own_job() -> KillOnCloseJob {
    let job = KillOnCloseJob::create().expect("the test's job could not be created");
    // SAFETY: the call takes nothing and gives the pseudo-handle of the calling process.
    let raw = unsafe { GetCurrentProcess() };
    // SAFETY: the pseudo-handle stands for this process and stays valid for its whole life.
    let this_process = unsafe { BorrowedHandle::borrow_raw(raw.0) };
    job.hold(this_process)
        .expect("the test process could not join its job");
    job
}

fn count(job: &KillOnCloseJob) -> u32 {
    job.active_processes()
        .expect("the job's processes could not be counted")
}

#[track_caller]
fn assert_alone(job: &KillOnCloseJob) {
    let is_alone = holds_within(ALONE_LIMIT, || count(job) == 1);
    let left = count(job);
    assert!(is_alone, "{left} processes are in the test's job");
}

// Left running by a test that failed, it would meet the next test's program through the single
// instance.
struct Program {
    child: Child,
}

impl Drop for Program {
    fn drop(&mut self) {
        // Nobody is left to tell of either: the test's own failure is already on its way.
        let _ = self.child.kill();
        let _ = holds_within(TREE_END_LIMIT, || {
            !matches!(self.child.try_wait(), Ok(None))
        });
    }
}

fn start_program(service: &Path, webview: &Path, variables: &[(&str, String)]) -> Program {
    let child = Command::new(PROGRAM)
        .env(SERVICE_FOLDER_VARIABLE, service)
        .env(WEBVIEW_FOLDER_VARIABLE, webview)
        .envs(variables.iter().map(|(name, value)| (name, value)))
        .spawn()
        .expect("the program could not be started");
    Program { child }
}

// Writes the script into the folder and gives the NODE_OPTIONS value that loads it.
fn required(folder: &Path, name: &str, script: &str) -> String {
    let file = folder.join(name);
    fs::write(&file, script).expect("the script for the backend could not be written");
    // Inside its quotes Node reads a backslash as an escape.
    let path = file.display().to_string().replace('\\', "/");
    format!("--require \"{path}\"")
}

// The variables with which the program's backend holds its exit until the marker is there.
fn hold_exit_until(marker: &Path, folder: &Path) -> [(&'static str, String); 2] {
    [
        ("NODE_OPTIONS", required(folder, "hold-exit.cjs", HOLD_EXIT)),
        (HOLD_VARIABLE, marker.display().to_string()),
    ]
}

// The variables with which the program's backend starts a process that outlives it, once the file
// `when` is there. The process writes its id into the file `left`.
fn leave_behind(when: &Path, left: &Path, folder: &Path) -> [(&'static str, String); 3] {
    [
        (
            "NODE_OPTIONS",
            required(folder, "leave-behind.cjs", LEAVE_BEHIND),
        ),
        (WHEN_VARIABLE, when.display().to_string()),
        (LEFT_VARIABLE, left.display().to_string()),
    ]
}

fn assert_runs(program: &mut Program) {
    let exit = program.child.try_wait();
    let exit = exit.expect("the program could not be polled");
    assert!(exit.is_none(), "the program exited: {exit:?}");
}

fn assert_answers(port: u16) {
    let status = health_status(port, None).expect("the backend did not answer");
    assert_eq!(status, UNAUTHORIZED);
}

fn assert_closed(port: u16) {
    let connection = TcpStream::connect((LOOPBACK_HOST, port));
    assert!(connection.is_err(), "port {port} still takes connections");
}

// Whether the stop was in order is the backend's side of it: here its end is only told.
fn assert_stop_told(text: &str) {
    let end = text.split_once(STOP_ASKED_NOTE).map(|(_, end)| end);
    let is_told = end.is_some_and(|end| {
        end.contains(STOPPED_IN_ORDER_NOTE) || end.contains("[shell] the backend's stop: ")
    });
    assert!(is_told, "the stop and its end are not in:\n{text}");
}

// The program must run all the while: a copy that exits at once with code 0 gave way to another
// copy of the program, which these tests cannot start beside. The journal keeps the lines of every
// start, so the port is the one of the listening line of that number; a copy that gives way
// writes none.
fn wait_for_port(
    program: &mut Program,
    journal: &Path,
    listening_line: usize,
    limit: Duration,
) -> u16 {
    let deadline = Instant::now() + limit;
    loop {
        let exit = program.child.try_wait();
        let exit = exit.expect("the program could not be polled");
        if let Some(status) = exit {
            fail_on_exit(status);
        }
        let text = read_journal_if_made(journal);
        if let Some(port) = listening_ports(&text).get(listening_line - 1) {
            return *port;
        }
        assert!(
            Instant::now() < deadline,
            "the backend did not listen within {limit:?}:\n{text}"
        );
        thread::sleep(POLL_PAUSE);
    }
}

fn fail_on_exit(status: ExitStatus) -> ! {
    if status.success() {
        panic!("the program left with code 0: it was closed, or gave way to another running copy");
    }
    panic!("the program exited with {status}");
}

fn wait_for_exit(program: &mut Program, limit: Duration) -> ExitStatus {
    let deadline = Instant::now() + limit;
    loop {
        let exit = program.child.try_wait();
        let exit = exit.expect("the program could not be polled");
        if let Some(status) = exit {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "the program did not exit within {limit:?}"
        );
        thread::sleep(POLL_PAUSE);
    }
}

// The journal appears only once the program has opened it.
fn read_journal_if_made(journal: &Path) -> String {
    match fs::read_to_string(journal) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
        Err(error) => panic!("the journal could not be read: {error}"),
    }
}

fn read_journal(journal: &Path) -> String {
    fs::read_to_string(journal).expect("the journal could not be read")
}

fn listening_ports(text: &str) -> Vec<u16> {
    let mut ports = Vec::new();
    for line in text.lines() {
        let Some((_, port)) = line.split_once(LISTENS_NOTE) else {
            continue;
        };
        let port = port
            .parse()
            .unwrap_or_else(|error| panic!("a listening line without a port: {line}: {error}"));
        ports.push(port);
    }
    ports
}

fn wait_for_window(process_id: u32) -> HWND {
    let deadline = Instant::now() + WINDOW_LIMIT;
    loop {
        if let Some(window) = main_window_of(process_id) {
            return window;
        }
        assert!(
            Instant::now() < deadline,
            "no window of the program within {WINDOW_LIMIT:?}"
        );
        thread::sleep(POLL_PAUSE);
    }
}

// Only a window of the program's own process counts: another program's window of the same title
// is never touched.
fn main_window_of(process_id: u32) -> Option<HWND> {
    let mut previous = None;
    loop {
        // SAFETY: the title is a constant string, and `previous` is a window this search found.
        let window =
            unsafe { FindWindowExW(None, previous, PCWSTR::null(), w!("Mythori")) }.ok()?;
        let mut owner = 0;
        // SAFETY: `owner` lives through the call, which only writes a process id into it.
        unsafe { GetWindowThreadProcessId(window, Some(&mut owner)) };
        if owner == process_id {
            return Some(window);
        }
        previous = Some(window);
    }
}

fn minimize(window: HWND) {
    // Only asks: the call that minimises at once waits for the program's window thread, without a
    // limit.
    // SAFETY: the window belongs to the program this test started.
    unsafe { ShowWindowAsync(window, SW_MINIMIZE) }
        .ok()
        .expect("the window could not be asked to minimise");
}

fn is_iconic(window: HWND) -> bool {
    // SAFETY: the call only reads the window's state.
    unsafe { IsIconic(window) }.as_bool()
}

// What a click on the window's close button comes to.
fn post_close(window: HWND) {
    // SAFETY: the window belongs to the program this test started, and the message carries nothing.
    unsafe { PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0)) }
        .expect("the window could not be asked to close");
}

fn is_visible(window: HWND) -> bool {
    // SAFETY: the call only reads the window's state.
    unsafe { IsWindowVisible(window) }.as_bool()
}

fn assert_visible(window: HWND, limit: Duration) {
    let is_shown = holds_within(limit, || is_visible(window));
    assert!(is_shown, "the window is not visible within {limit:?}");
}
