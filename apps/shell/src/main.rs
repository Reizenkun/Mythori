// A release build opens no console window beside the program's own window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(feature = "dev-bridge")]
mod dev_bridge;

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::thread;

use mythori_launch::system::job::KillOnCloseJob;
use mythori_launch::system::journal::{Journal, LOGS_FOLDER};
use mythori_launch::system::launch::{
    BackendAddress, LaunchPlan, PORT_DEADLINE, RunningBackend, exit_detail, launch,
};
use mythori_launch::system::master_key::load_or_create;
use mythori_launch::tools::failure::{FailureCode, LaunchFailure};
use mythori_launch::tools::program::{BackendProgram, folder_text, plain_folder};
use mythori_launch::tools::service_folder::default_service_folder;
use tauri::{AppHandle, Manager, Url};

const BRIDGE_WITHOUT_GLOBAL_API: &str = "the development bridge needs its config overlay: start it with `npm run dev:window -- --config tauri.dev-bridge.conf.json`";
const GLOBAL_API_WITHOUT_BRIDGE: &str = "this build gives the page the Tauri API object without the development bridge: remove withGlobalTauri from its configuration";
// The launcher names here the address of the server it holds.
const DEV_SERVER_VARIABLE: &str = "MYTHORI_DEV_SERVER";
const DEV_ADDRESS_WITHOUT_ITS_SERVER: &str = "this build opens a development address that no launcher vouches for: start the window with `npm run dev:window`";
// The origin of the interface the program carries; the backend answers no other browser page.
const EMBEDDED_ORIGIN: &str = "http://tauri.localhost";
const BACKEND_THREAD: &str = "backend";
const MAIN_WINDOW: &str = "main";

type BackendSlot = OnceLock<Result<BackendAddress, LaunchFailure>>;

// The launch's outcome and the open journal, which the window's command and other threads read
// while the launch runs on its own thread.
struct Shell {
    backend: Arc<BackendSlot>,
    journal: Arc<OnceLock<Journal>>,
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
        show_main_window(app);
    });
    let builder = tauri::Builder::default()
        .plugin(single_instance)
        .invoke_handler(tauri::generate_handler![backend_address])
        .setup(|app| {
            start_backend(app.handle());
            Ok(())
        });
    #[cfg(feature = "dev-bridge")]
    let builder = builder.plugin(dev_bridge::plugin());
    builder
        .run(context)
        .expect("the Tauri application failed to start or run");
}

// The window asks for the address as soon as it loads, and the launch may still run: the wait
// happens on a blocking thread so the command's async thread stays free.
#[tauri::command]
async fn backend_address(shell: tauri::State<'_, Shell>) -> Result<BackendAddress, LaunchFailure> {
    let slot = Arc::clone(&shell.backend);
    let waited = tauri::async_runtime::spawn_blocking(move || slot.wait().clone()).await;
    waited.unwrap_or_else(|error| {
        Err(LaunchFailure {
            code: FailureCode::Start,
            detail: format!("the wait for the backend failed: {error}"),
        })
    })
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

// Before the journal opens there is no place to tell a failure.
fn note_if_open(app: &AppHandle, text: &str) {
    let Some(shell) = app.try_state::<Shell>() else {
        return;
    };
    if let Some(journal) = shell.journal.get() {
        journal.note(text);
    }
}

// Without the job nothing would take the backend down with the shell, so no backend starts.
fn start_backend(app: &AppHandle) {
    let shell = Shell {
        backend: Arc::default(),
        journal: Arc::default(),
    };
    let backend = Arc::clone(&shell.backend);
    app.manage(shell);
    let job = match KillOnCloseJob::create() {
        Ok(job) => job,
        Err(error) => {
            let detail = format!("the job object could not be created: {error}");
            settle(&backend, Err(launch_failure(FailureCode::Job, detail)));
            return;
        }
    };
    app.manage(job);
    let handle = app.clone();
    let spawned = thread::Builder::new()
        .name(BACKEND_THREAD.to_owned())
        .spawn(move || run_backend(handle));
    if let Err(error) = spawned {
        let detail = format!("the backend's thread could not start: {error}");
        settle(&backend, Err(launch_failure(FailureCode::Start, detail)));
    }
}

fn run_backend(app: AppHandle) {
    let shell = app.state::<Shell>();
    let job = app.state::<KillOnCloseJob>();
    let journal = match open_journal(&app) {
        Ok(journal) => shell.journal.get_or_init(|| journal),
        Err(failure) => {
            settle(&shell.backend, Err(failure));
            return;
        }
    };
    let launched = service_folder(&app).and_then(|service| {
        // The key is read from its file at every launch and kept nowhere after it.
        let master_key = load_or_create(&service)?;
        // Both texts exist before the launch: a folder the line cannot name starts no backend.
        let service_text = folder_text(&service, "service folder", FailureCode::Journal)?;
        let installed = program_folder(&app)?;
        let program_text = folder_text(&installed, "program's folder", FailureCode::Program)?;
        let program = backend_program(&app)?;
        let dev_url = app.config().build.dev_url.as_ref();
        let origin = window_origin(tauri::is_dev(), dev_url);
        launch(&LaunchPlan {
            program: &program,
            job: &job,
            journal,
            window_origin: &origin,
            master_key: &master_key,
            service_folder: &service_text,
            program_folder: &program_text,
            port_deadline: PORT_DEADLINE,
        })
    });
    match launched {
        Ok(backend) => {
            settle(&shell.backend, Ok(backend.address.clone()));
            wait_for_exit(backend, journal);
        }
        Err(failure) => {
            journal.note(&format!(
                "launch failed: {:?}: {}",
                failure.code, failure.detail
            ));
            settle(&shell.backend, Err(failure));
        }
    }
}

fn wait_for_exit(backend: RunningBackend, journal: &Journal) {
    let RunningBackend {
        mut child, stdin, ..
    } = backend;
    match child.wait() {
        Ok(status) => journal.note(&exit_detail(status)),
        Err(error) => journal.note(&format!("the backend's exit could not be read: {error}")),
    }
    drop(stdin);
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

// Only one launch runs, and it settles the slot once, so a second value never comes.
fn settle(slot: &BackendSlot, outcome: Result<BackendAddress, LaunchFailure>) {
    let _ = slot.set(outcome);
}

fn launch_failure(code: FailureCode, detail: String) -> LaunchFailure {
    LaunchFailure { code, detail }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use tauri::WebviewWindowBuilder;
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets};
    use tauri::webview::InvokeRequest;

    use super::*;

    const DEV_URL: &str = "http://localhost:5173/";
    const DEV_ORIGIN: &str = "http://localhost:5173";
    const PORT: u16 = 49152;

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

    // Asks the command through the mock runtime, the way the window's call reaches it.
    fn answer_of(outcome: Result<BackendAddress, LaunchFailure>) -> Result<Value, Value> {
        let backend = Arc::new(BackendSlot::new());
        settle(&backend, outcome);
        let app = mock_builder()
            .manage(Shell {
                backend,
                journal: Arc::default(),
            })
            .invoke_handler(tauri::generate_handler![backend_address])
            .build(mock_context(noop_assets()))
            .expect("the mock application did not start");
        let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("the mock window did not open");
        let request = InvokeRequest {
            cmd: "backend_address".into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: EMBEDDED_ORIGIN.parse().expect("the origin is a URL"),
            body: InvokeBody::default(),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        };
        get_ipc_response(&webview, request)
            .map(|body| body.deserialize().expect("the answer is not JSON"))
    }

    #[test]
    fn the_command_gives_the_address() {
        let token = "ab".repeat(32);
        let address = BackendAddress {
            port: PORT,
            token: token.clone(),
        };

        let answer = answer_of(Ok(address));

        assert_eq!(answer, Ok(json!({ "port": PORT, "token": token })));
    }

    #[test]
    fn the_command_gives_the_failure() {
        let silent = launch_failure(FailureCode::Silent, "no port line came".to_owned());

        let answer = answer_of(Err(silent));

        let expected = json!({ "code": "silent", "detail": "no port line came" });
        assert_eq!(answer, Err(expected));
    }
}
