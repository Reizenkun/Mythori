// Naming the app's commands makes each one need a capability, so the window can call only what a
// capability file grants it.
fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&["backend_address"]);
    let attributes = tauri_build::Attributes::new().app_manifest(manifest);
    tauri_build::try_build(attributes).expect("the shell's build script failed");
}
