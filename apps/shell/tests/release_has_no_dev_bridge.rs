// The release check: a build for users holds neither the development bridge's crate nor a
// configuration that turns the bridge on. It inspects the build without the feature, also when the
// tests themselves run with it. Evidence it cannot gather fails the check rather than passing it.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const BRIDGE_CRATE: &str = "tauri-plugin-mcp-bridge";
const BRIDGE_FEATURE: &str = "dev-bridge";
const OVERLAY_FILE: &str = "tauri.dev-bridge.conf.json";
const RELEASE_CONFIG_FILE: &str = "tauri.conf.json";
const WINDOWS_CONFIG_FILE: &str = "tauri.windows.conf.json";
const INSTALLER_CONFIG_FILE: &str = "tauri.installer.conf.json";
const CAPABILITIES_FOLDER: &str = "capabilities";
// withGlobalTauri is the key in a JSON configuration, with-global-tauri in a TOML one.
const BRIDGE_WORDS: [&str; 4] = [
    "withGlobalTauri",
    "with-global-tauri",
    "mcp-bridge",
    BRIDGE_FEATURE,
];

#[test]
fn release_dependencies_do_not_include_the_bridge_crate() {
    let release_tree = dependency_tree(&[]);
    let bridge_tree = dependency_tree(&["--features", BRIDGE_FEATURE]);

    assert!(
        lists_crate(&bridge_tree, BRIDGE_CRATE),
        "the search does not find {BRIDGE_CRATE} even with the {BRIDGE_FEATURE} feature:\n{bridge_tree}"
    );
    assert!(
        !lists_crate(&release_tree, BRIDGE_CRATE),
        "a build without the {BRIDGE_FEATURE} feature depends on {BRIDGE_CRATE}:\n{release_tree}"
    );
}

#[test]
fn release_configs_do_not_name_the_bridge() {
    for path in release_configs() {
        let words = bridge_words_in(&read(&path));
        assert!(
            words.is_empty(),
            "{} names {words:?}: a build for users would turn the development bridge on",
            path.display()
        );
    }
}

#[test]
fn the_overlay_names_what_the_release_check_looks_for() {
    let words = bridge_words_in(&read(&shell_folder().join(OVERLAY_FILE)));
    for expected in ["withGlobalTauri", "mcp-bridge", BRIDGE_FEATURE] {
        assert!(
            words.contains(&expected),
            "the search does not find {expected} in {OVERLAY_FILE}"
        );
    }
}

fn shell_folder() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

// Dev-dependencies never reach the built program, so only normal and build edges count. --locked
// reads the committed lock file, as a release build does, instead of resolving anew.
fn dependency_tree(feature_args: &[&str]) -> String {
    let manifest = shell_folder().join("Cargo.toml");
    let output = Command::new(env!("CARGO"))
        .arg("tree")
        .arg("--manifest-path")
        .arg(&manifest)
        .args(["--edges", "normal,build", "--prefix", "none", "--locked"])
        .args(feature_args)
        .output()
        .expect("cargo tree could not be started");
    assert!(
        output.status.success(),
        "cargo tree {feature_args:?} failed with {}:\n{}",
        output.status,
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn lists_crate(tree: &str, name: &str) -> bool {
    let prefix = format!("{name} ");
    tree.lines()
        .any(|line| line.trim_start().starts_with(&prefix))
}

fn release_configs() -> Vec<PathBuf> {
    let folder = shell_folder();
    let mut configs = vec![
        folder.join(RELEASE_CONFIG_FILE),
        folder.join(INSTALLER_CONFIG_FILE),
    ];
    let windows_config = folder.join(WINDOWS_CONFIG_FILE);
    if exists(&windows_config) {
        configs.push(windows_config);
    }
    let capabilities = folder.join(CAPABILITIES_FOLDER);
    if exists(&capabilities) {
        collect_files(&capabilities, &mut configs);
    }
    configs
}

fn bridge_words_in(text: &str) -> Vec<&'static str> {
    BRIDGE_WORDS
        .into_iter()
        .filter(|word| text.contains(word))
        .collect()
}

// A path whose existence cannot be told fails the check instead of counting as absent.
fn exists(path: &Path) -> bool {
    path.try_exists()
        .unwrap_or_else(|error| panic!("cannot tell whether {} exists: {error}", path.display()))
}

fn read(path: &Path) -> String {
    fs::read_to_string(path)
        .unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()))
}

fn collect_files(folder: &Path, files: &mut Vec<PathBuf>) {
    let entries = fs::read_dir(folder)
        .unwrap_or_else(|error| panic!("cannot read the folder {}: {error}", folder.display()));
    for entry in entries {
        let entry = entry.unwrap_or_else(|error| {
            panic!("cannot read an entry of {}: {error}", folder.display())
        });
        let path = entry.path();
        let file_type = entry
            .file_type()
            .unwrap_or_else(|error| panic!("cannot read the type of {}: {error}", path.display()));
        if file_type.is_dir() {
            collect_files(&path, files);
            continue;
        }
        files.push(path);
    }
}
