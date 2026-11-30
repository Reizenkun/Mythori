// A release build opens no console window beside the program's own window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(feature = "dev-bridge")]
mod dev_bridge;

const BRIDGE_WITHOUT_GLOBAL_API: &str = "the development bridge needs its config overlay: start it with `npx tauri dev --config tauri.dev-bridge.conf.json`";
const GLOBAL_API_WITHOUT_BRIDGE: &str = "this build gives the page the Tauri API object without the development bridge: remove withGlobalTauri from its configuration";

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

fn main() {
    let context = tauri::generate_context!();
    let has_bridge = cfg!(feature = "dev-bridge");
    let has_global_api = context.config().app.with_global_tauri;
    check_bridge_matches_config(has_bridge, has_global_api)
        .expect("the configuration is unsafe to start");

    let builder = tauri::Builder::default();
    #[cfg(feature = "dev-bridge")]
    let builder = builder.plugin(dev_bridge::plugin());
    builder
        .run(context)
        .expect("the Tauri application failed to start or run");
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
