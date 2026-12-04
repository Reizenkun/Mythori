use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;

use crate::system::dpapi;
use crate::tools::failure::{FailureCode, LaunchFailure};
use crate::tools::token::lower_hex;

pub const MASTER_KEY_FILE: &str = "master-key";
// 256 bits, the length of the key the backend encrypts service keys with.
const MASTER_KEY_BYTES: usize = 32;
// Windows protects 32 bytes in a few hundred, so a longer file is not a key and is not read whole.
const MAX_STORED_BYTES: u64 = 4096;
// Each start writes a draft of its own, so two starts at once never write into one file.
const DRAFT_PREFIX: &str = "master-key.draft-";
const TOO_LONG: &str = "the stored master key is longer than 4096 bytes";
const NOT_32_BYTES: &str = "the stored master key is not 32 bytes long";
const GONE_AFTER_STORE: &str = "the master key is gone right after it was stored";

// No Clone, no Serialize and no comparison: the key leaves the shell only as the text of the
// launch line, and a debug print shows none of it.
pub struct MasterKey {
    bytes: [u8; MASTER_KEY_BYTES],
}

impl MasterKey {
    pub fn to_text(&self) -> String {
        lower_hex(&self.bytes)
    }
}

impl fmt::Debug for MasterKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("MasterKey").finish_non_exhaustive()
    }
}

// The key is read from its file at every start. A file that is there and cannot be read stops the
// start and is left as it is: a new key in its place would make every service key stored before
// unreadable. With no file a new key is stored, and the key returned is the one read back from the
// file, which is another start's when that start stored first.
pub fn load_or_create(service_folder: &Path) -> Result<MasterKey, LaunchFailure> {
    let path = service_folder.join(MASTER_KEY_FILE);
    if let Some(key) = read_stored(&path)? {
        return Ok(key);
    }
    store_new(service_folder, &path)?;
    read_stored(&path)?.ok_or_else(|| master_key_failure(GONE_AFTER_STORE.to_owned()))
}

// `None` is only a missing file: no key was stored yet.
fn read_stored(path: &Path) -> Result<Option<MasterKey>, LaunchFailure> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(unread(error)),
    };
    let mut reader = file.take(MAX_STORED_BYTES + 1);
    let mut blob = Vec::new();
    reader.read_to_end(&mut blob).map_err(unread)?;
    // The limit is used up only when the file holds more than the bytes allowed.
    if reader.limit() == 0 {
        return Err(master_key_failure(TOO_LONG.to_owned()));
    }
    let plain = dpapi::unprotect(&blob).map_err(|error| {
        let detail = format!("Windows could not open the stored master key for this user: {error}");
        master_key_failure(detail)
    })?;
    let bytes = <[u8; MASTER_KEY_BYTES]>::try_from(plain)
        .map_err(|_| master_key_failure(NOT_32_BYTES.to_owned()))?;
    Ok(Some(MasterKey { bytes }))
}

fn store_new(service_folder: &Path, path: &Path) -> Result<(), LaunchFailure> {
    fs::create_dir_all(service_folder).map_err(|error| {
        let detail = format!("the folder of the master key could not be made: {error}");
        master_key_failure(detail)
    })?;
    let mut bytes = [0u8; MASTER_KEY_BYTES];
    let draft_suffix = getrandom::fill(&mut bytes)
        .and_then(|()| getrandom::u64())
        .map_err(|error| {
            let detail = format!("no random bytes for a new master key: {error}");
            master_key_failure(detail)
        })?;
    let blob = dpapi::protect(&bytes).map_err(|error| {
        let detail = format!("Windows could not protect the new master key: {error}");
        master_key_failure(detail)
    })?;
    let draft = service_folder.join(format!("{DRAFT_PREFIX}{draft_suffix:016x}"));
    store_whole(&draft, path, &blob).map_err(|error| {
        let detail = format!("the new master key could not be stored: {error}");
        master_key_failure(detail)
    })
}

// The key appears under its name only whole: the draft is written and synced, then linked. A link
// onto a name that exists fails, so a key another start linked first is never replaced.
fn store_whole(draft: &Path, path: &Path, blob: &[u8]) -> io::Result<()> {
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(draft)?;
    let _draft = DraftRemoval { path: draft };
    write_synced(file, blob)?;
    match fs::hard_link(draft, path) {
        // Another start linked its key first, and that key is the one read back.
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        linked => linked,
    }
}

// Takes the file, so it is closed before the link is made and before the draft is removed.
fn write_synced(mut file: File, blob: &[u8]) -> io::Result<()> {
    file.write_all(blob)?;
    file.sync_all()
}

// Removes the draft when the store ends, linked or not: a linked key lives on under its own name.
struct DraftRemoval<'a> {
    path: &'a Path,
}

impl Drop for DraftRemoval<'_> {
    fn drop(&mut self) {
        // A draft that cannot be removed holds only the protected key, and the start goes on.
        let _ = fs::remove_file(self.path);
    }
}

fn unread(error: io::Error) -> LaunchFailure {
    master_key_failure(format!("the stored master key could not be read: {error}"))
}

// The window shows the detail, so it holds the system's own words and never a path or a key.
fn master_key_failure(detail: String) -> LaunchFailure {
    LaunchFailure {
        code: FailureCode::MasterKey,
        detail,
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Barrier;
    use std::thread;

    use super::*;
    use crate::test::test_folder::TestFolder;

    const TEXT_CHARACTERS: usize = 64;
    const STARTS_AT_ONCE: usize = 8;

    fn key_file(service_folder: &Path) -> PathBuf {
        service_folder.join(MASTER_KEY_FILE)
    }

    fn stored_bytes(service_folder: &Path) -> Vec<u8> {
        fs::read(key_file(service_folder)).expect("the stored key could not be read as a file")
    }

    fn load(service_folder: &Path) -> MasterKey {
        load_or_create(service_folder).expect("no key was given")
    }

    fn refusal(service_folder: &Path) -> LaunchFailure {
        let failure = load_or_create(service_folder).expect_err("a key was given");
        assert_eq!(failure.code, FailureCode::MasterKey);
        failure
    }

    fn names_in(folder: &Path) -> Vec<String> {
        let entries = fs::read_dir(folder).expect("the folder could not be listed");
        let mut names: Vec<String> = entries
            .map(|entry| {
                let entry = entry.expect("an entry of the folder could not be read");
                entry.file_name().to_string_lossy().into_owned()
            })
            .collect();
        names.sort();
        names
    }

    fn holds(haystack: &[u8], needle: &[u8]) -> bool {
        haystack
            .windows(needle.len())
            .any(|window| window == needle)
    }

    // Writes `content` as the stored key, then expects a refusal that leaves the file as it was.
    fn refusal_of_stored(content: &[u8]) -> LaunchFailure {
        let folder = TestFolder::new();
        fs::write(key_file(folder.path()), content).expect("the stored key could not be written");

        let failure = refusal(folder.path());

        let is_unchanged = stored_bytes(folder.path()) == content;
        assert!(is_unchanged, "the refused file was changed");
        assert_eq!(names_in(folder.path()), [MASTER_KEY_FILE]);
        failure
    }

    // Stores a real key, changes its file with `change`, then expects a refusal that leaves it.
    fn refusal_of_changed_blob(change: impl FnOnce(&mut Vec<u8>)) -> LaunchFailure {
        let folder = TestFolder::new();
        load(folder.path());
        let mut blob = stored_bytes(folder.path());
        change(&mut blob);
        fs::write(key_file(folder.path()), &blob).expect("the changed key could not be written");

        let failure = refusal(folder.path());

        let is_unchanged = stored_bytes(folder.path()) == blob;
        assert!(is_unchanged, "the refused file was changed");
        failure
    }

    fn refusal_of_a_folder_named_as_the_key(folder: &TestFolder) -> LaunchFailure {
        let path = key_file(folder.path());
        fs::create_dir(&path).expect("the folder in the key's place could not be made");

        let failure = refusal(folder.path());

        assert!(path.is_dir(), "the folder in the key's place is gone");
        assert_eq!(names_in(folder.path()), [MASTER_KEY_FILE]);
        failure
    }

    fn refusal_of_a_file_as_the_service_folder(folder: &TestFolder) -> LaunchFailure {
        let service = folder.path().join("service");
        fs::write(&service, b"a file")
            .expect("the file in the folder's place could not be written");

        let failure = refusal(&service);

        let is_unchanged = fs::read(&service).expect("the file could not be read") == b"a file";
        assert!(is_unchanged, "the file in the folder's place was changed");
        failure
    }

    #[test]
    fn an_empty_folder_gets_a_key_of_64_lower_case_hex_characters() {
        let folder = TestFolder::new();

        let key = load(folder.path());

        assert!(key_file(folder.path()).is_file(), "no key file was stored");
        let text = key.to_text();
        assert_eq!(text.len(), TEXT_CHARACTERS);
        let is_lower_case_hex = text
            .chars()
            .all(|character| matches!(character, '0'..='9' | 'a'..='f'));
        assert!(is_lower_case_hex, "the key's text is not lower-case hex");
    }

    #[test]
    fn a_second_start_reads_the_same_key_and_leaves_the_file() {
        let folder = TestFolder::new();
        let first = load(folder.path());
        let stored = stored_bytes(folder.path());

        let second = load(folder.path());

        assert!(
            first.to_text() == second.to_text(),
            "the second start got another key"
        );
        let is_unchanged = stored_bytes(folder.path()) == stored;
        assert!(is_unchanged, "the second start changed the file");
    }

    #[test]
    fn a_folder_missing_two_levels_deep_is_made() {
        let folder = TestFolder::new();
        let service = folder.path().join("one").join("two");

        load(&service);

        assert!(key_file(&service).is_file(), "no key file was stored");
    }

    #[test]
    fn the_file_holds_neither_the_key_s_bytes_nor_its_text() {
        let folder = TestFolder::new();

        let key = load(folder.path());

        let stored = stored_bytes(folder.path());
        assert!(
            !holds(&stored, &key.bytes),
            "the file holds the key's bytes"
        );
        let text = key.to_text();
        assert!(
            !holds(&stored, text.as_bytes()),
            "the file holds the key's text"
        );
    }

    #[test]
    fn two_folders_get_different_keys() {
        let first = TestFolder::new();
        let second = TestFolder::new();

        let first_key = load(first.path());
        let second_key = load(second.path());

        assert!(
            first_key.to_text() != second_key.to_text(),
            "two folders got one key"
        );
    }

    #[test]
    fn starts_at_once_on_an_empty_folder_get_one_key_and_leave_no_draft() {
        let folder = TestFolder::new();
        let barrier = Barrier::new(STARTS_AT_ONCE);

        let texts: Vec<String> = thread::scope(|scope| {
            let starts: Vec<_> = (0..STARTS_AT_ONCE)
                .map(|_| {
                    scope.spawn(|| {
                        barrier.wait();
                        load(folder.path()).to_text()
                    })
                })
                .collect();
            starts
                .into_iter()
                .map(|start| start.join().expect("a start panicked"))
                .collect()
        });

        let stored = load(folder.path()).to_text();
        let is_one_key = texts.iter().all(|text| *text == stored);
        assert!(is_one_key, "the starts got different keys");
        assert_eq!(names_in(folder.path()), [MASTER_KEY_FILE]);
    }

    #[test]
    fn a_garbage_file_is_refused_and_left() {
        let failure = refusal_of_stored(b"not a blob that Windows made");

        let reason = "Windows could not open the stored master key for this user: ";
        assert!(failure.detail.starts_with(reason), "{}", failure.detail);
    }

    #[test]
    fn a_blob_with_its_last_byte_changed_is_refused_and_left() {
        let failure = refusal_of_changed_blob(|blob| {
            let last = blob.last_mut().expect("the stored key is empty");
            *last ^= 1;
        });

        let reason = "Windows could not open the stored master key for this user: ";
        assert!(failure.detail.starts_with(reason), "{}", failure.detail);
    }

    #[test]
    fn a_blob_cut_by_one_byte_and_an_empty_file_are_refused_and_left() {
        let cut = refusal_of_changed_blob(|blob| {
            blob.pop();
        });
        let empty = refusal_of_stored(b"");

        let reason = "Windows could not open the stored master key for this user: ";
        assert!(cut.detail.starts_with(reason), "{}", cut.detail);
        assert!(empty.detail.starts_with(reason), "{}", empty.detail);
    }

    #[test]
    fn a_protected_key_of_31_bytes_is_refused_and_left() {
        let blob = dpapi::protect(&[7; MASTER_KEY_BYTES - 1]).expect("31 bytes were not protected");

        let failure = refusal_of_stored(&blob);

        assert_eq!(failure.detail, NOT_32_BYTES);
    }

    #[test]
    fn a_file_of_5000_bytes_is_refused_as_too_long_and_left() {
        let failure = refusal_of_stored(&[0; 5000]);

        assert_eq!(
            failure.detail,
            "the stored master key is longer than 4096 bytes"
        );
    }

    #[test]
    fn a_folder_named_as_the_key_is_refused_and_left() {
        let folder = TestFolder::new();

        let failure = refusal_of_a_folder_named_as_the_key(&folder);

        let reason = "the stored master key could not be read: ";
        assert!(failure.detail.starts_with(reason), "{}", failure.detail);
    }

    #[test]
    fn a_service_folder_that_is_a_file_is_refused_and_left() {
        let folder = TestFolder::new();

        let failure = refusal_of_a_file_as_the_service_folder(&folder);

        let reason = "the folder of the master key could not be made: ";
        assert!(failure.detail.starts_with(reason), "{}", failure.detail);
    }

    #[test]
    fn a_refusal_names_no_folder() {
        let garbage = TestFolder::new();
        fs::write(key_file(garbage.path()), b"garbage").expect("the garbage could not be written");
        let folder_as_key = TestFolder::new();
        let file_as_folder = TestFolder::new();

        let refusals = [
            (&garbage, refusal(garbage.path())),
            (
                &folder_as_key,
                refusal_of_a_folder_named_as_the_key(&folder_as_key),
            ),
            (
                &file_as_folder,
                refusal_of_a_file_as_the_service_folder(&file_as_folder),
            ),
        ];

        for (folder, failure) in refusals {
            let path = folder.path().display().to_string();
            let name = folder
                .path()
                .file_name()
                .expect("the test folder has no name")
                .to_string_lossy();
            let names_the_folder =
                failure.detail.contains(&path) || failure.detail.contains(&*name);
            assert!(!names_the_folder, "{}", failure.detail);
        }
    }

    #[test]
    fn a_debug_print_shows_none_of_the_key() {
        let folder = TestFolder::new();
        let key = load(folder.path());

        let printed = format!("{key:?}");

        assert!(
            !printed.contains(&key.to_text()),
            "the debug print shows the key's text"
        );
        assert!(
            printed == "MasterKey { .. }",
            "the debug print shows more than the type"
        );
    }
}
