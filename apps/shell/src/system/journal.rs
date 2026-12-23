use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::process::Stdio;

pub const JOURNAL_FILE: &str = "backend.log";
// The journal's folder inside the shell's service folder.
pub const LOGS_FOLDER: &str = "logs";
// A debug build takes its service folder from this variable, so the program a test starts writes
// its journal into the test's folder and never into the user's.
#[cfg(debug_assertions)]
pub const SERVICE_FOLDER_VARIABLE: &str = "MYTHORI_SERVICE_FOLDER";
// Sets the shell's own lines apart from the backend's output in the same file.
const NOTE_PREFIX: &str = "[shell] ";

#[derive(Debug)]
pub struct Journal {
    file: File,
}

impl Journal {
    // Appends and never truncates: the lines of an earlier run tell why it failed.
    pub fn open(logs_folder: &Path) -> io::Result<Self> {
        fs::create_dir_all(logs_folder)?;
        let file = OpenOptions::new()
            .append(true)
            .create(true)
            .open(logs_folder.join(JOURNAL_FILE))?;
        Ok(Self { file })
    }

    pub fn stdio(&self) -> io::Result<Stdio> {
        let file = self.file.try_clone()?;
        Ok(Stdio::from(file))
    }

    pub fn writer(&self) -> io::Result<File> {
        self.file.try_clone()
    }

    pub fn note(&self, text: &str) {
        write_note(&self.file, text);
    }
}

// The line goes in one write, so the backend's output appended to the same file cannot cut a note
// in two. A note that cannot be written is dropped: the journal is the place failures are told, and
// there is no other.
pub(crate) fn write_note(mut file: &File, text: &str) {
    let line = format!("{NOTE_PREFIX}{text}\n");
    let _ = file.write_all(line.as_bytes());
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use super::*;
    use crate::test::test_child::exit_within;
    use crate::test::test_folder::TestFolder;
    use crate::test::test_stand_in::NODE_LIMIT;

    fn journal_text(logs_folder: &Path) -> String {
        fs::read_to_string(logs_folder.join(JOURNAL_FILE)).expect("the journal could not be read")
    }

    #[test]
    fn open_makes_the_logs_folder() {
        let folder = TestFolder::new();
        let logs = folder.path().join("data").join("logs");

        let _journal = Journal::open(&logs).expect("the journal could not be opened");

        assert!(logs.join(JOURNAL_FILE).is_file());
    }

    #[test]
    fn a_second_open_appends() {
        let folder = TestFolder::new();

        Journal::open(folder.path())
            .expect("the first open failed")
            .note("first run");
        Journal::open(folder.path())
            .expect("the second open failed")
            .note("second run");

        assert_eq!(
            journal_text(folder.path()),
            "[shell] first run\n[shell] second run\n"
        );
    }

    #[test]
    fn a_note_is_one_line_marked_as_the_shell_s() {
        let folder = TestFolder::new();
        let journal = Journal::open(folder.path()).expect("the journal could not be opened");

        journal.note("the backend exited");

        assert_eq!(journal_text(folder.path()), "[shell] the backend exited\n");
    }

    #[test]
    fn a_child_writes_through_stdio_into_the_journal() {
        let folder = TestFolder::new();
        let journal = Journal::open(folder.path()).expect("the journal could not be opened");
        journal.note("before the child");
        let stderr = journal.stdio().expect("no stdio from the journal");

        let mut child = Command::new("node")
            .args(["-e", "process.stderr.write('from the child\\n')"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(stderr)
            .spawn()
            .expect("node could not be started");
        let status = exit_within(&mut child, NODE_LIMIT).expect("the child did not end");

        assert!(status.success(), "{status}");
        assert_eq!(
            journal_text(folder.path()),
            "[shell] before the child\nfrom the child\n"
        );
    }

    #[test]
    fn open_fails_when_the_logs_folder_is_a_file() {
        let folder = TestFolder::new();
        let logs = folder.path().join("logs");
        fs::write(&logs, b"").expect("the file in the folder's place could not be written");

        let result = Journal::open(&logs);

        assert!(result.is_err(), "{result:?}");
    }
}
