// The whole program, started as a user starts it: its backend listens, its window opens, a second
// start gives way to it, killing it takes down everything it started, and a start after the kill
// takes the master key the first start stored. There is one test only, because a second would meet
// the first copy through the single instance. With the bridge feature the program refuses to start
// without its overlay, so the file holds no test then.
#![cfg(all(debug_assertions, not(feature = "dev-bridge")))]

#[path = "../src/test/test_folder.rs"]
mod test_folder;
#[path = "../src/test/test_http.rs"]
mod test_http;
#[path = "../src/test/test_wait.rs"]
mod test_wait;

use std::fs;
use std::io;
use std::net::TcpStream;
use std::os::windows::io::BorrowedHandle;
use std::path::Path;
use std::process::{Child, Command, ExitStatus};
use std::thread;
use std::time::{Duration, Instant};

use mythori_launch::system::job::KillOnCloseJob;
use mythori_launch::system::journal::{JOURNAL_FILE, LOGS_FOLDER, SERVICE_FOLDER_VARIABLE};
use mythori_launch::system::launch::LISTENS_NOTE;
use mythori_launch::system::master_key::{MASTER_KEY_FILE, load_or_create};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Threading::GetCurrentProcess;
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GetWindowThreadProcessId, IsIconic, SW_MINIMIZE, ShowWindow,
};
use windows::core::{PCWSTR, w};

use test_folder::TestFolder;
use test_http::health_status;
use test_wait::holds_within;

const PROGRAM: &str = env!("CARGO_BIN_EXE_mythori-shell");
const WEBVIEW_FOLDER_VARIABLE: &str = "WEBVIEW2_USER_DATA_FOLDER";
const LOOPBACK_HOST: &str = "127.0.0.1";
const LISTENS_LIMIT: Duration = Duration::from_secs(60);
const WINDOW_LIMIT: Duration = Duration::from_secs(30);
const SECOND_COPY_LIMIT: Duration = Duration::from_secs(15);
const RESTORE_LIMIT: Duration = Duration::from_secs(5);
const TREE_END_LIMIT: Duration = Duration::from_secs(10);
const POLL_PAUSE: Duration = Duration::from_millis(20);
const UNAUTHORIZED: u16 = 401;

#[test]
fn the_program_starts_once_and_takes_its_tree_down_when_killed() {
    let folder = TestFolder::new();
    let service = folder.path().join("service");
    let webview = folder.path().join("webview");
    let journal = service.join(LOGS_FOLDER).join(JOURNAL_FILE);
    let job = join_own_job();
    assert_eq!(count(job), 1, "the test's job holds more than the test");

    let mut first = start_program(&service, &webview);
    let port = wait_for_port(&mut first, &journal, 1);
    let status = health_status(port, None).expect("the backend did not answer");
    assert_eq!(status, UNAUTHORIZED);

    let window = wait_for_window(first.id());
    minimize(window);
    let is_minimized = holds_within(RESTORE_LIMIT, || is_iconic(window));
    assert!(is_minimized, "the window did not minimise");

    let mut second = start_program(&service, &webview);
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

    first.kill().expect("the program could not be killed");
    let is_tree_gone = holds_within(TREE_END_LIMIT, || count(job) == 1);
    assert!(
        is_tree_gone,
        "{} processes are in the test's job",
        count(job)
    );
    let connection = TcpStream::connect((LOOPBACK_HOST, port));
    assert!(
        connection.is_err(),
        "the backend's port still takes connections"
    );

    let key_file = service.join(MASTER_KEY_FILE);
    let stored = fs::read(&key_file).expect("the first start stored no master key");
    let mut restarted = start_program(&service, &webview);
    wait_for_port(&mut restarted, &journal, 2);
    let is_unchanged = fs::read(&key_file).expect("the master key could not be read") == stored;
    assert!(is_unchanged, "the restart changed the stored master key");
    let key_text = load_or_create(&service)
        .expect("the stored master key could not be opened")
        .to_text();
    let holds_key = read_journal(&journal).contains(&key_text);
    assert!(!holds_key, "the journal holds the master key");

    restarted
        .kill()
        .expect("the restarted program could not be killed");
    let is_tree_gone = holds_within(TREE_END_LIMIT, || count(job) == 1);
    assert!(
        is_tree_gone,
        "{} processes are in the test's job after the restart",
        count(job)
    );

    // The folder's removal fails the test, naming the folder, when anything still holds it.
    drop(folder);
}

// The program and all it starts land in the test's own job, where the test counts them. Closing
// the job would end the test process too, so its handle stays open until the process exits: then
// Windows closes it and ends whatever a failed test left running.
fn join_own_job() -> &'static KillOnCloseJob {
    let job = KillOnCloseJob::create().expect("the test's job could not be created");
    // SAFETY: the call takes nothing and gives the pseudo-handle of the calling process.
    let raw = unsafe { GetCurrentProcess() };
    // SAFETY: the pseudo-handle stands for this process and stays valid for its whole life.
    let this_process = unsafe { BorrowedHandle::borrow_raw(raw.0) };
    job.hold(this_process)
        .expect("the test process could not join its job");
    Box::leak(Box::new(job))
}

fn count(job: &KillOnCloseJob) -> u32 {
    job.active_processes()
        .expect("the job's processes could not be counted")
}

fn start_program(service: &Path, webview: &Path) -> Child {
    Command::new(PROGRAM)
        .env(SERVICE_FOLDER_VARIABLE, service)
        .env(WEBVIEW_FOLDER_VARIABLE, webview)
        .spawn()
        .expect("the program could not be started")
}

// The program must run all the while: a copy that exits at once with code 0 gave way to another
// copy of the program, which this test cannot start beside. The journal keeps the lines of every
// start, so the port is the one of the listening line of that number; a copy that gives way
// writes none.
fn wait_for_port(program: &mut Child, journal: &Path, listening_line: usize) -> u16 {
    let deadline = Instant::now() + LISTENS_LIMIT;
    loop {
        let exit = program.try_wait().expect("the program could not be polled");
        if let Some(status) = exit {
            fail_on_exit(status);
        }
        let text = read_journal_if_made(journal);
        if let Some(port) = listening_ports(&text).get(listening_line - 1) {
            return *port;
        }
        assert!(
            Instant::now() < deadline,
            "the backend did not listen within {LISTENS_LIMIT:?}:\n{text}"
        );
        thread::sleep(POLL_PAUSE);
    }
}

fn fail_on_exit(status: ExitStatus) -> ! {
    if status.success() {
        panic!("another copy of the program is running: this copy gave way to it");
    }
    panic!("the program exited with {status}");
}

fn wait_for_exit(program: &mut Child, limit: Duration) -> ExitStatus {
    let deadline = Instant::now() + limit;
    loop {
        let exit = program.try_wait().expect("the program could not be polled");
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
    // SAFETY: the window belongs to the program this test started. The answer says whether the
    // window was visible before, not whether the call worked, so it is not read.
    let _ = unsafe { ShowWindow(window, SW_MINIMIZE) };
}

fn is_iconic(window: HWND) -> bool {
    // SAFETY: the call only reads the window's state.
    unsafe { IsIconic(window) }.as_bool()
}
