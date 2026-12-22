// A release build opens no console window beside the program's own window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(feature = "dev-bridge")]
mod dev_bridge;

#[cfg(test)]
use std::cell::Cell;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;

use mythori_launch::system::backend::{
    Backend, BackendState, LaunchParts, Limits, STATE_WAIT_LIMIT, StopOutcome, note_failed_launch,
};
use mythori_launch::system::journal::{Journal, LOGS_FOLDER};
use mythori_launch::system::launch::BackendAddress;
use mythori_launch::system::master_key::load_or_create;
use mythori_launch::tools::closing::{AfterStop, Closing};
use mythori_launch::tools::failure::{FailureCode, LaunchFailure};
use mythori_launch::tools::program::{BackendProgram, folder_text, plain_folder};
use mythori_launch::tools::service_folder::default_service_folder;
use tauri::ipc::Invoke;
use tauri::{AppHandle, Manager, Runtime, Url, Window, WindowEvent};

// Set by a test on its own thread while it asks a command. A command that runs on that thread would
// run on the main thread in the program.
#[cfg(test)]
thread_local! {
    static IS_ASKING: Cell<bool> = const { Cell::new(false) };
}

const BRIDGE_WITHOUT_GLOBAL_API: &str = "the development bridge needs its config overlay: start it with `npm run dev:window -- --config tauri.dev-bridge.conf.json`";
const GLOBAL_API_WITHOUT_BRIDGE: &str = "this build gives the page the Tauri API object without the development bridge: remove withGlobalTauri from its configuration";
// The launcher names here the address of the server it holds.
const DEV_SERVER_VARIABLE: &str = "MYTHORI_DEV_SERVER";
const DEV_ADDRESS_WITHOUT_ITS_SERVER: &str = "this build opens a development address that no launcher vouches for: start the window with `npm run dev:window`";
// The origin of the interface the program carries; the backend answers no other browser page.
const EMBEDDED_ORIGIN: &str = "http://tauri.localhost";
const STOP_THREAD: &str = "backend-stop";
const SHOW_THREAD: &str = "window-show";
const MAIN_WINDOW: &str = "main";

struct Shell {
    backend: Backend,
    closing: Mutex<Closing>,
}

impl Shell {
    // Taken before any lock of the backend's keeper, never after it. Its flags stay whole also when
    // a thread panics with it.
    fn closing(&self) -> MutexGuard<'_, Closing> {
        self.closing.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

// The bridge and the page's global API object come together or not at all. A build for users
// whose configuration got withGlobalTauri from outside the tree, through the --config flag or the
// TAURI_CONFIG variable, refuses to start too.
fn check_bridge_matches_config(has_bridge: bool, has_global_api: bool) -> Result<(), &'static str> {
    match (has_bridge, has_global_api) {
        (true, true) | (false, false) => Ok(()),
        (true, false) => Err(BRIDGE_WITHOUT_GLOBAL_API),
        (false, true) => Err(GLOBAL_API_WITHOUT_BRIDGE),
    }
}

// A window at a development address shows whatever answers there. A build with one starts only
// beside the launcher that holds the server at that address and names it in the variable.
fn check_dev_server_is_held(
    dev_address: Option<&Url>,
    held: Option<&str>,
) -> Result<(), &'static str> {
    match (dev_address, held.map(Url::parse)) {
        (None, _) => Ok(()),
        (Some(address), Some(Ok(held))) if held == *address => Ok(()),
        _ => Err(DEV_ADDRESS_WITHOUT_ITS_SERVER),
    }
}

fn main() {
    let context = tauri::generate_context!();
    let has_bridge = cfg!(feature = "dev-bridge");
    let has_global_api = context.config().app.with_global_tauri;
    check_bridge_matches_config(has_bridge, has_global_api)
        .expect("the configuration is unsafe to start");
    // The window opens the development address in any build without Tauri's `custom-protocol`
    // feature, which only `tauri build` adds: the same condition as in `window_origin`. A value of
    // the variable that is not Unicode names no address.
    let dev_address = context
        .config()
        .build
        .dev_url
        .as_ref()
        .filter(|_| tauri::is_dev());
    let held = dev_address.and_then(|_| std::env::var(DEV_SERVER_VARIABLE).ok());
    check_dev_server_is_held(dev_address, held.as_deref())
        .expect("the development address is unsafe to open");

    // Registered first, so that a second copy leaves before it starts anything of its own.
    let single_instance = tauri_plugin_single_instance::init(|app, _arguments, _folder| {
        let shell = app.try_state::<Shell>();
        if shell.is_none_or(|shell| shell.closing().reopen()) {
            show_from_own_thread(app);
        } else {
            let text = "a second start came while the program was exiting; nothing was opened";
            note_if_open(app, text);
        }
    });
    let builder = tauri::Builder::default()
        .plugin(single_instance)
        .invoke_handler(commands())
        .setup(|app| {
            let handle = app.handle().clone();
            let prepare = Box::new(move || prepare_launch(&handle));
            app.manage(Shell {
                backend: Backend::new(prepare, Limits::default()),
                closing: Mutex::default(),
            });
            begin_backend(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.label() == MAIN_WINDOW
                && hold_close(window)
            {
                api.prevent_close();
            }
        });
    #[cfg(feature = "dev-bridge")]
    let builder = builder.plugin(dev_bridge::plugin());
    builder
        .run(context)
        .expect("the Tauri application failed to start or run");
}

// The one list of what the program answers: its tests ask through the same.
fn commands<R: Runtime>() -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![backend_address, backend_state, start_backend]
}

// The window asks for the address as soon as it loads, and the launch may still run: the wait
// happens on a blocking thread so the command's async thread stays free.
#[tauri::command]
async fn backend_address(shell: tauri::State<'_, Shell>) -> Result<BackendAddress, LaunchFailure> {
    let backend = shell.backend.clone();
    let waited = tauri::async_runtime::spawn_blocking(move || backend.address()).await;
    waited.unwrap_or_else(|error| {
        Err(LaunchFailure {
            code: FailureCode::Start,
            detail: format!("the wait for the backend failed: {error}"),
        })
    })
}

// Answers a window that has seen no state at once, and any other as soon as the state is not the
// one it has seen. That wait has a limit of its own and is on a blocking thread too.
#[tauri::command]
async fn backend_state(
    shell: tauri::State<'_, Shell>,
    after: Option<u64>,
) -> Result<BackendState, String> {
    let backend = shell.backend.clone();
    let wait = move || backend.state_after(after, STATE_WAIT_LIMIT);
    let waited = tauri::async_runtime::spawn_blocking(wait).await;
    waited.map_err(|error| format!("the wait for the backend's state failed: {error}"))
}

// Only begins a start: how it goes is told by the state. A refusal writes the journal, and a
// command so marked runs on the runtime's threads, not on the main one.
#[tauri::command(async)]
fn start_backend(shell: tauri::State<'_, Shell>) -> Result<(), LaunchFailure> {
    #[cfg(test)]
    assert!(
        !IS_ASKING.get(),
        "the start ran on the thread that asked for it"
    );
    // Held over the start: a closing that begins beside it finds the start and stops it. It is let
    // go before the note, so that a window closing meanwhile, which takes this lock on the main
    // thread, does not wait for this command's write.
    let closing = shell.closing();
    let started = if closing.is_closing() {
        let detail = "the program is closing".to_owned();
        Err(launch_failure(FailureCode::Stopped, detail))
    } else {
        shell.backend.start()
    };
    drop(closing);
    if let Err(failure) = &started {
        note_refused_start(&shell.backend, failure);
    }
    started
}

// The window goes at once, and the program follows it when the backend has stopped. Says whether
// the close is held back for that.
fn hold_close(window: &Window) -> bool {
    let app = window.app_handle();
    let shell = app.state::<Shell>();
    // Before the hide, so that a second start handled during it finds a closing to turn round. The
    // lock is not held over the hide: while Windows hides the window it may run the handler of a
    // second start on this very thread, and that one takes the lock too.
    let has_begun = shell.closing().begin();
    if let Err(error) = window.hide() {
        note_if_open(
            app,
            &format!("the main window could not be hidden: {error}"),
        );
    }
    if !has_begun {
        return true;
    }
    let handle = app.clone();
    let spawned = thread::Builder::new()
        .name(STOP_THREAD.to_owned())
        .spawn(move || stop_and_leave(&handle));
    if let Err(error) = spawned {
        shell.closing().cancel();
        note_if_open(app, &format!("the backend's stop could not begin: {error}"));
        return false;
    }
    true
}

fn stop_and_leave(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let outcome = shell.backend.stop();
    // Held over what follows from it: a second start of the program finds either a closing it can
    // still turn round, or a program that is leaving.
    let mut closing = shell.closing();
    match closing.finish() {
        AfterStop::Exit => app.exit(0),
        AfterStop::StartAgain => {
            if let StopOutcome::NotEnded { detail } = outcome {
                let text = "the window is back, and the backend's stop had not ended";
                note_if_open(app, &format!("{text}: {detail}"));
            }
            // The keeper refuses a start that cannot be, and the refusal is noted there.
            begin_backend(app);
        }
    }
}

// The single-instance plugin tells of a second start inside a window message, which may arrive while
// the main thread hides the window. A show made there would leave the window hidden for good; one
// from another thread waits for the event loop's turn.
fn show_from_own_thread(app: &AppHandle) {
    let handle = app.clone();
    let spawned = thread::Builder::new()
        .name(SHOW_THREAD.to_owned())
        .spawn(move || show_main_window(&handle));
    if let Err(error) = spawned {
        let text = "the main window is shown at once, without a thread of its own";
        note_if_open(app, &format!("{text}: {error}"));
        show_main_window(app);
    }
}

// A second start of the program brings the first copy's window forward instead.
fn show_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        note_if_open(app, "a second start found no main window to show");
        return;
    };
    let shown = window
        .unminimize()
        .and_then(|()| window.show())
        .and_then(|()| window.set_focus());
    if let Err(error) = shown {
        note_if_open(app, &format!("the main window could not be shown: {error}"));
    }
}

// The keeper has the journal once a launch's preparation has succeeded. Before that, and after a
// preparation that failed, these notes have no place.
fn note_if_open(app: &AppHandle, text: &str) {
    let Some(shell) = app.try_state::<Shell>() else {
        return;
    };
    if let Some(journal) = shell.backend.journal() {
        journal.note(text);
    }
}

// The keeper has the journal once a start's preparation has succeeded. Until then a refusal has no
// place to be told.
fn note_refused_start(backend: &Backend, failure: &LaunchFailure) {
    if let Some(journal) = backend.journal() {
        let detail = &failure.detail;
        journal.note(&format!("the backend was not started: {detail}"));
    }
}

// The window's call for the address answers with the reason of a start that is refused.
fn begin_backend(app: &AppHandle) {
    let shell = app.state::<Shell>();
    if let Err(failure) = shell.backend.start() {
        note_refused_start(&shell.backend, &failure);
    }
}

// Runs at every start of the backend. The keeper has the journal only once this has succeeded, so
// a failure after the journal is open is noted here.
fn prepare_launch(app: &AppHandle) -> Result<LaunchParts, LaunchFailure> {
    let journal = Arc::new(open_journal(app)?);
    let parts = launch_parts(app, Arc::clone(&journal));
    if let Err(failure) = &parts {
        note_failed_launch(&journal, failure);
    }
    parts
}

fn launch_parts(app: &AppHandle, journal: Arc<Journal>) -> Result<LaunchParts, LaunchFailure> {
    let service = service_folder(app)?;
    // The key is read from its file at every launch and kept nowhere after it.
    let master_key = load_or_create(&service)?;
    // Both texts exist before the launch: a folder the line cannot name starts no backend.
    let service_text = folder_text(&service, "service folder", FailureCode::Journal)?;
    let installed = program_folder(app)?;
    let program_text = folder_text(&installed, "program's folder", FailureCode::Program)?;
    let dev_url = app.config().build.dev_url.as_ref();
    Ok(LaunchParts {
        program: backend_program(app)?,
        journal,
        window_origin: window_origin(tauri::is_dev(), dev_url),
        master_key,
        service_folder: service_text,
        program_folder: program_text,
    })
}

// Under `tauri dev` the window loads the interface from the development server, so its requests
// carry that server's origin.
fn window_origin(is_dev: bool, dev_url: Option<&Url>) -> String {
    match dev_url {
        Some(url) if is_dev => url.origin().ascii_serialization(),
        _ => EMBEDDED_ORIGIN.to_owned(),
    }
}

fn open_journal(app: &AppHandle) -> Result<Journal, LaunchFailure> {
    let folder = service_folder(app)?;
    Journal::open(&folder.join(LOGS_FOLDER)).map_err(|error| {
        let detail = format!("the journal could not be opened: {error}");
        launch_failure(FailureCode::Journal, detail)
    })
}

// The journal, the key file and the launch line all take the service folder from here.
fn service_folder(app: &AppHandle) -> Result<PathBuf, LaunchFailure> {
    if let Some(folder) = chosen_service_folder() {
        return nameable_service_folder(folder);
    }
    let installed = app.path().app_local_data_dir().map_err(|error| {
        let detail = format!("the shell's service folder is unknown: {error}");
        launch_failure(FailureCode::Journal, detail)
    })?;
    let folder = default_service_folder(installed, cfg!(debug_assertions)).ok_or_else(|| {
        let detail = "the shell's service folder has no name".to_owned();
        launch_failure(FailureCode::Journal, detail)
    })?;
    nameable_service_folder(folder)
}

// The launch line names the service folder as text: a folder it cannot name is refused before the
// journal or the key file is made in it.
fn nameable_service_folder(folder: PathBuf) -> Result<PathBuf, LaunchFailure> {
    folder_text(&folder, "service folder", FailureCode::Journal)?;
    Ok(folder)
}

#[cfg(debug_assertions)]
fn chosen_service_folder() -> Option<PathBuf> {
    std::env::var_os(mythori_launch::system::journal::SERVICE_FOLDER_VARIABLE).map(PathBuf::from)
}

#[cfg(not(debug_assertions))]
fn chosen_service_folder() -> Option<PathBuf> {
    None
}

// The folder the program is installed in, in its plain form. A debug build's is the folder of its
// executable.
fn program_folder(app: &AppHandle) -> Result<PathBuf, LaunchFailure> {
    let folder = app.path().resource_dir().map_err(|error| {
        let detail = format!("the program's folder is unknown: {error}");
        launch_failure(FailureCode::Program, detail)
    })?;
    plain_folder(&folder)
}

#[cfg(debug_assertions)]
fn backend_program(_app: &AppHandle) -> Result<BackendProgram, LaunchFailure> {
    Ok(mythori_launch::tools::program::development_program())
}

#[cfg(not(debug_assertions))]
fn backend_program(app: &AppHandle) -> Result<BackendProgram, LaunchFailure> {
    mythori_launch::tools::program::installed_program(&program_folder(app)?)
}

fn launch_failure(code: FailureCode, detail: String) -> LaunchFailure {
    LaunchFailure { code, detail }
}

#[cfg(test)]
mod test {
    pub mod test_folder;
    pub mod test_wait;
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::fs;
    use std::path::Path;
    use std::time::{Duration, Instant};

    use mythori_launch::system::backend::Phase;
    use mythori_launch::system::journal::JOURNAL_FILE;
    use serde_json::{Value, json};
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, noop_assets};
    use tauri::webview::InvokeRequest;
    use tauri::{App, WebviewWindowBuilder};

    use super::*;
    use crate::test::test_folder::TestFolder;
    use crate::test::test_wait::holds_within;

    const DEV_URL: &str = "http://localhost:5173/";
    const DEV_ORIGIN: &str = "http://localhost:5173";
    const PORT: u16 = 49152;
    const UNCHANGED: Duration = Duration::from_millis(300);
    const STOPPING_SEEN_LIMIT: Duration = Duration::from_secs(60);
    // The keeper's own limit starts with the stop. On a loaded machine it could force the held
    // stand-in out before the command is asked; the marker ends the stop long before this one.
    const HELD_STOP_LIMIT: Duration = Duration::from_secs(600);
    const REFUSED_START_NOTE: &str = "the backend was not started: ";
    // Gives its port at once and leaves in order on the stop line.
    const STAND_IN: &str = "\
        const lines = require('readline').createInterface({ input: process.stdin });\
        lines.on('line', (line) => { if (line === 'stop') process.exit(0); });\
        process.stdout.write('MYTHORI_PORT=49152\\n');";
    // Gives its port at once too, and leaves in order after the stop line only once the file that
    // its argument names is there.
    const HELD_STAND_IN: &str = "\
        const { existsSync } = require('fs');\
        const leaveOnceMarked = () => { if (existsSync(process.argv[1])) process.exit(0); };\
        const lines = require('readline').createInterface({ input: process.stdin });\
        lines.on('line', (line) => { if (line === 'stop') setInterval(leaveOnceMarked, 20); });\
        process.stdout.write('MYTHORI_PORT=49152\\n');";

    #[test]
    fn a_build_for_users_starts_without_the_global_api() {
        assert_eq!(check_bridge_matches_config(false, false), Ok(()));
    }

    #[test]
    fn a_build_for_users_refuses_the_global_api() {
        assert_eq!(
            check_bridge_matches_config(false, true),
            Err(GLOBAL_API_WITHOUT_BRIDGE)
        );
    }

    #[test]
    fn the_bridge_refuses_to_start_without_its_overlay() {
        assert_eq!(
            check_bridge_matches_config(true, false),
            Err(BRIDGE_WITHOUT_GLOBAL_API)
        );
    }

    #[test]
    fn the_bridge_starts_with_its_overlay() {
        assert_eq!(check_bridge_matches_config(true, true), Ok(()));
    }

    fn dev_url() -> Url {
        DEV_URL.parse().expect("the development address is a URL")
    }

    #[test]
    fn a_built_window_has_the_embedded_origin() {
        assert_eq!(window_origin(false, Some(&dev_url())), EMBEDDED_ORIGIN);
    }

    #[test]
    fn a_development_window_has_the_dev_server_origin() {
        assert_eq!(window_origin(true, Some(&dev_url())), DEV_ORIGIN);
    }

    #[test]
    fn a_development_window_without_a_dev_server_has_the_embedded_origin() {
        assert_eq!(window_origin(true, None), EMBEDDED_ORIGIN);
    }

    // A program built by cargo, `cargo test` included, opens what the configuration names. A
    // development address there would show whatever server holds that port, a foreign one too.
    #[test]
    fn the_window_of_a_cargo_build_opens_the_carried_interface() {
        let app = mock_builder()
            .build(tauri::generate_context!(assets = noop_assets()))
            .expect("the mock application did not build");
        let windows = &app.config().app.windows;
        assert!(!windows.is_empty(), "the configuration names no window");
        for config in windows {
            let window = WebviewWindowBuilder::from_config(app.handle(), config)
                .expect("the window's configuration was refused")
                .build()
                .expect("the window was not built");
            let url = window
                .url()
                .expect("the window's address could not be read");
            assert_eq!(
                url.origin().ascii_serialization(),
                EMBEDDED_ORIGIN,
                "the window opens {url}"
            );
        }
    }

    #[test]
    fn a_build_without_a_development_address_starts_without_the_variable() {
        assert_eq!(check_dev_server_is_held(None, None), Ok(()));
    }

    #[test]
    fn a_build_without_a_development_address_ignores_the_variable() {
        assert_eq!(
            check_dev_server_is_held(None, Some("not an address")),
            Ok(())
        );
    }

    #[test]
    fn a_development_address_without_the_variable_is_refused() {
        assert_eq!(
            check_dev_server_is_held(Some(&dev_url()), None),
            Err(DEV_ADDRESS_WITHOUT_ITS_SERVER)
        );
    }

    #[test]
    fn a_development_address_the_variable_names_starts() {
        assert_eq!(
            check_dev_server_is_held(Some(&dev_url()), Some(DEV_URL)),
            Ok(())
        );
    }

    #[test]
    fn the_variable_may_name_the_address_without_its_trailing_slash() {
        let without_slash = DEV_URL.trim_end_matches('/');

        assert_eq!(
            check_dev_server_is_held(Some(&dev_url()), Some(without_slash)),
            Ok(())
        );
    }

    #[test]
    fn a_development_address_the_variable_does_not_name_is_refused() {
        assert_eq!(
            check_dev_server_is_held(Some(&dev_url()), Some("http://localhost:5174/")),
            Err(DEV_ADDRESS_WITHOUT_ITS_SERVER)
        );
    }

    #[test]
    fn a_variable_that_is_not_an_address_is_refused() {
        assert_eq!(
            check_dev_server_is_held(Some(&dev_url()), Some("not an address")),
            Err(DEV_ADDRESS_WITHOUT_ITS_SERVER)
        );
    }

    // The program's commands over this backend, on the mock runtime. The context is the program's
    // own, so the window may call only what the capability file grants it.
    fn app_over(backend: &Backend) -> App<MockRuntime> {
        let app = mock_builder()
            .manage(Shell {
                backend: backend.clone(),
                closing: Mutex::default(),
            })
            .invoke_handler(commands())
            .build(tauri::generate_context!(assets = noop_assets()))
            .expect("the mock application did not start");
        WebviewWindowBuilder::new(&app, MAIN_WINDOW, Default::default())
            .build()
            .expect("the mock window did not open");
        app
    }

    // Asks a command the way the window's call reaches it.
    fn ask(app: &App<MockRuntime>, command: &str, arguments: Value) -> Result<Value, Value> {
        let webview = app
            .get_webview_window(MAIN_WINDOW)
            .expect("the mock window is gone");
        let request = InvokeRequest {
            cmd: command.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: EMBEDDED_ORIGIN.parse().expect("the origin is a URL"),
            body: InvokeBody::Json(arguments),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        };
        IS_ASKING.set(true);
        let answer = get_ipc_response(&webview, request);
        IS_ASKING.set(false);
        answer.map(|body| body.deserialize().expect("the answer is not JSON"))
    }

    // The script is its text and, after it, its arguments.
    fn stand_in_parts(folder: &Path, script: &[OsString]) -> LaunchParts {
        let mut arguments = vec![OsString::from("-e")];
        arguments.extend_from_slice(script);
        LaunchParts {
            program: BackendProgram {
                program: PathBuf::from("node"),
                arguments,
            },
            journal: Arc::new(Journal::open(folder).expect("the journal could not be opened")),
            window_origin: EMBEDDED_ORIGIN.to_owned(),
            master_key: load_or_create(folder).expect("no master key"),
            service_folder: r"C:\service".to_owned(),
            program_folder: r"C:\program".to_owned(),
        }
    }

    fn stand_in_backend(folder: &TestFolder) -> Backend {
        backend_of(folder, vec![STAND_IN.into()], Limits::default())
    }

    fn backend_of(folder: &TestFolder, script: Vec<OsString>, limits: Limits) -> Backend {
        let path = folder.path().to_owned();
        let prepare = Box::new(move || Ok(stand_in_parts(&path, &script)));
        Backend::new(prepare, limits)
    }

    fn journal_text(folder: &TestFolder) -> String {
        let path = folder.path().join(JOURNAL_FILE);
        fs::read_to_string(path).expect("the journal could not be read")
    }

    // Its start is over, and every later one fails the same way.
    fn failed_backend(code: FailureCode, detail: &'static str) -> Backend {
        let prepare = Box::new(move || Err(launch_failure(code, detail.to_owned())));
        let backend = Backend::new(prepare, Limits::default());
        backend.start().expect("the start was refused");
        backend
            .address()
            .expect_err("a failed start has an address");
        backend
    }

    #[test]
    fn the_command_gives_the_address() {
        let folder = TestFolder::new();
        let backend = stand_in_backend(&folder);
        backend.start().expect("the start was refused");

        let answer = ask(&app_over(&backend), "backend_address", json!({})).expect("no address");

        let address = backend.address().expect("the stand-in did not start");
        assert_eq!(answer, json!({ "port": PORT, "token": address.token }));
        assert_eq!(backend.stop(), StopOutcome::InOrder);
    }

    #[test]
    fn the_command_gives_the_failure() {
        let backend = failed_backend(FailureCode::MasterKey, "the key file is damaged");

        let answer = ask(&app_over(&backend), "backend_address", json!({}));

        let expected = json!({ "code": "master_key", "detail": "the key file is damaged" });
        assert_eq!(answer, Err(expected));
    }

    #[test]
    fn a_window_that_has_seen_no_state_gets_the_present_one() {
        let folder = TestFolder::new();
        let app = app_over(&stand_in_backend(&folder));

        let answer = ask(&app, "backend_state", json!({}));

        let expected = json!({ "revision": 0, "phase": "stopped", "failure": null });
        assert_eq!(answer, Ok(expected));
    }

    #[test]
    fn a_window_that_has_seen_the_present_state_gets_the_next_one() {
        let backend = failed_backend(FailureCode::MasterKey, "the key file is damaged");
        let app = app_over(&backend);
        let seen = backend.state().revision;

        let asked = Instant::now();
        let changing = thread::spawn(move || {
            thread::sleep(UNCHANGED);
            backend.start()
        });
        let answer = ask(&app, "backend_state", json!({ "after": seen })).expect("no state");
        let took = asked.elapsed();

        assert!(took >= UNCHANGED, "it answered after {took:?}: {answer}");
        let revision = answer["revision"].as_u64().expect("no revision");
        assert!(revision > seen, "{answer}");
        let started = changing.join().expect("the change panicked");
        assert_eq!(started, Ok(()));
    }

    #[test]
    fn the_state_names_its_failure_s_code_in_the_window_s_words() {
        let backend = failed_backend(FailureCode::PortLine, "no port in the line");

        let answer = ask(
            &app_over(&backend),
            "backend_state",
            json!({ "after": null }),
        );

        let failure = json!({ "code": "port_line", "detail": "no port in the line" });
        let expected = json!({ "revision": 2, "phase": "stopped", "failure": failure });
        assert_eq!(answer, Ok(expected));
    }

    #[test]
    fn a_revision_that_is_no_whole_number_of_zero_or_more_is_refused() {
        let folder = TestFolder::new();
        let app = app_over(&stand_in_backend(&folder));

        for after in [json!(1.5), json!(-1)] {
            let refusal = ask(&app, "backend_state", json!({ "after": after }))
                .expect_err("a state was told after no revision");
            let text = refusal.as_str().expect("the refusal is no text");
            assert!(text.starts_with("invalid args `after` "), "{text}");
        }
    }

    #[test]
    fn the_window_starts_a_stopped_backend_and_leaves_a_running_one() {
        let folder = TestFolder::new();
        let backend = stand_in_backend(&folder);
        let app = app_over(&backend);

        assert_eq!(ask(&app, "start_backend", json!({})), Ok(Value::Null));

        let phase = backend.state().phase;
        let has_begun = matches!(phase, Phase::Starting | Phase::Running);
        assert!(has_begun, "{phase:?}");
        backend.address().expect("the stand-in did not start");
        let running = backend.state();
        assert_eq!(running.phase, Phase::Running);

        assert_eq!(ask(&app, "start_backend", json!({})), Ok(Value::Null));

        assert_eq!(backend.state(), running);
        assert_eq!(backend.stop(), StopOutcome::InOrder);
    }

    #[test]
    fn the_window_starts_no_backend_while_the_program_closes() {
        let folder = TestFolder::new();
        let backend = stand_in_backend(&folder);
        let app = app_over(&backend);
        assert!(app.state::<Shell>().closing().begin());

        let answer = ask(&app, "start_backend", json!({}));

        let expected = json!({ "code": "stopped", "detail": "the program is closing" });
        assert_eq!(answer, Err(expected));
        assert_eq!(backend.state().revision, 0);
    }

    #[test]
    fn a_start_the_closing_program_refuses_is_noted_and_begins_nothing() {
        let folder = TestFolder::new();
        let backend = stand_in_backend(&folder);
        backend.start().expect("the start was refused");
        backend.address().expect("the stand-in did not start");
        assert_eq!(backend.stop(), StopOutcome::InOrder);
        let before = backend.state().revision;
        let app = app_over(&backend);
        assert!(app.state::<Shell>().closing().begin());

        let answer = ask(&app, "start_backend", json!({}));

        let expected = json!({ "code": "stopped", "detail": "the program is closing" });
        assert_eq!(answer, Err(expected));
        let state = backend.state();
        assert_eq!((state.revision, state.phase), (before, Phase::Stopped));
        let journal = journal_text(&folder);
        let note = format!("{REFUSED_START_NOTE}the program is closing\n");
        assert!(journal.contains(&note), "{journal}");
    }

    #[test]
    fn a_start_the_keeper_refuses_is_told_to_the_window_and_noted() {
        let folder = TestFolder::new();
        let marker = folder.path().join("go");
        let script = vec![HELD_STAND_IN.into(), marker.clone().into()];
        let limits = Limits {
            stop: HELD_STOP_LIMIT,
            ..Limits::default()
        };
        let backend = backend_of(&folder, script, limits);
        let app = app_over(&backend);
        backend.start().expect("the start was refused");
        backend.address().expect("the stand-in did not start");
        let stopped = backend.clone();
        let stopping = thread::spawn(move || stopped.stop());
        let is_stopping = holds_within(STOPPING_SEEN_LIMIT, || {
            backend.state().phase == Phase::Stopping
        });

        let answer = ask(&app, "start_backend", json!({}));
        let refusal = backend.start();

        // Before any assertion: a failed one would leave the stand-in held.
        fs::write(&marker, b"").expect("the marker could not be made");
        let outcome = stopping.join().expect("the stop panicked");
        assert!(is_stopping, "the stop was not seen to begin");
        let failure = refusal.expect_err("the keeper took a start during a stop");
        assert_ne!(failure.detail, "the program is closing");
        let expected = serde_json::to_value(&failure).expect("the failure is not JSON");
        assert_eq!(answer, Err(expected));
        let journal = journal_text(&folder);
        let note = format!("{REFUSED_START_NOTE}{}\n", failure.detail);
        assert!(journal.contains(&note), "{journal}");
        assert_eq!(outcome, StopOutcome::InOrder);
        assert_eq!(backend.state().phase, Phase::Stopped);
    }
}
