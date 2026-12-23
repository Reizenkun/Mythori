// The release check: a build for users holds neither the development bridge's crate nor a
// configuration that turns the bridge on. It inspects the build without the feature, also when the
// tests themselves run with it. Evidence it cannot gather fails the check rather than passing it.

#[path = "../src/test/test_child.rs"]
mod test_child;
#[path = "../src/test/test_folder.rs"]
mod test_folder;

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use test_child::exit_within;
use test_folder::TestFolder;

const BRIDGE_CRATE: &str = "tauri-plugin-mcp-bridge";
const BRIDGE_FEATURE: &str = "dev-bridge";
const OVERLAY_FILE: &str = "tauri.dev-bridge.conf.json";
const RELEASE_CONFIG_FILE: &str = "tauri.conf.json";
const WINDOWS_CONFIG_FILE: &str = "tauri.windows.conf.json";
const INSTALLER_CONFIG_FILE: &str = "tauri.installer.conf.json";
const CAPABILITIES_FOLDER: &str = "capabilities";
// It takes a second or two, and may wait while another cargo downloads.
const CARGO_TREE_LIMIT: Duration = Duration::from_secs(120);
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
// reads the committed lock file, as a release build does, instead of resolving anew. Cargo writes
// into files, so that nothing has to read its output while it is waited for.
fn dependency_tree(feature_args: &[&str]) -> String {
    let manifest = shell_folder().join("Cargo.toml");
    let folder = TestFolder::new();
    let tree_file = folder.path().join("tree.txt");
    let errors_file = folder.path().join("errors.txt");
    let mut cargo = Command::new(env!("CARGO"))
        .arg("tree")
        .arg("--manifest-path")
        .arg(&manifest)
        .args(["--edges", "normal,build", "--prefix", "none", "--locked"])
        .args(feature_args)
        .stdin(Stdio::null())
        .stdout(create(&tree_file))
        .stderr(create(&errors_file))
        .spawn()
        .expect("cargo tree could not be started");
    let exit = exit_within(&mut cargo, CARGO_TREE_LIMIT);
    let tree = fs::read_to_string(&tree_file);
    let errors = fs::read_to_string(&errors_file);
    match (exit, tree, errors) {
        (Ok(status), Ok(tree), Ok(_)) if status.success() => tree,
        (exit, tree, errors) => panic!(
            "cargo tree {feature_args:?} gave no tree: {exit:?}, its output: {:?}, its errors:\n{}",
            tree.err(),
            errors.unwrap_or_else(|error| format!("they could not be read: {error}"))
        ),
    }
}

fn create(path: &Path) -> File {
    File::create(path).unwrap_or_else(|error| panic!("cannot create {}: {error}", path.display()))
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
