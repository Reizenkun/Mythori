#[cfg(not(debug_assertions))]
compile_error!(
    "the dev-bridge feature opens an unauthenticated control socket and must never be compiled in a release profile"
);

// The crate listens on every address by default. Its socket has no password and runs any code in
// the window and any command of the shell, so it stays on this machine.
const BIND_ADDRESS: &str = "127.0.0.1";

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_mcp_bridge::Builder::new()
        .bind_address(BIND_ADDRESS)
        .build()
}
