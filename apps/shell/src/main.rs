// A release build opens no console window beside the program's own window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let context = tauri::generate_context!();
    tauri::Builder::default()
        .run(context)
        .expect("the Tauri application failed to start or run");
}
