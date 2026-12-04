use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;

// A folder of its own for one test. It is removed when the test ends, and a folder that cannot be
// removed fails the test.
pub struct TestFolder {
    path: PathBuf,
}

impl TestFolder {
    pub fn new() -> Self {
        let suffix = getrandom::u64().expect("no random number for the folder's name");
        let path = env::temp_dir().join(format!("mythori-shell-test-{suffix:016x}"));
        fs::create_dir(&path)
            .unwrap_or_else(|error| panic!("cannot create {}: {error}", path.display()));
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TestFolder {
    fn drop(&mut self) {
        let Err(error) = fs::remove_dir_all(&self.path) else {
            return;
        };
        let message = format!(
            "cannot remove the test folder {}: {error}",
            self.path.display()
        );
        // A second panic while the test is already failing would abort the whole run.
        if thread::panicking() {
            eprintln!("{message}");
            return;
        }
        panic!("{message}");
    }
}
