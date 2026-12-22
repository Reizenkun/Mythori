use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

use crate::tools::failure::{FailureCode, LaunchFailure};

const RUNTIME_FOLDER: &str = "runtime";
const NODE_FILE: &str = "node.exe";
const BACKEND_FOLDER: &str = "backend";
const BACKEND_FILE: &str = "backend.mjs";
const NO_PLAIN_FOLDER: &str = "the program's folder has no plain Windows path";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackendProgram {
    pub program: PathBuf,
    pub arguments: Vec<OsString>,
}

// Tauri gives the resource folder with the \\?\ prefix, and the backend starts from the folder's
// plain form. A folder that has none is refused rather than passed on with the prefix.
pub fn plain_folder(folder: &Path) -> Result<PathBuf, LaunchFailure> {
    let plain = dunce::simplified(folder);
    if is_verbatim(plain) {
        return Err(LaunchFailure {
            code: FailureCode::Program,
            detail: NO_PLAIN_FOLDER.to_owned(),
        });
    }
    Ok(plain.to_path_buf())
}

// The text of a folder the launch line names: JSON carries only Unicode text, and the backend
// takes a folder only as a full path. The detail says what is wrong and never holds the path.
pub fn folder_text(folder: &Path, what: &str, code: FailureCode) -> Result<String, LaunchFailure> {
    let Some(text) = folder.to_str() else {
        let detail = format!("the {what} is not Unicode text");
        return Err(LaunchFailure { code, detail });
    };
    if !folder.is_absolute() {
        let detail = format!("the {what} is not a full path");
        return Err(LaunchFailure { code, detail });
    }
    Ok(text.to_owned())
}

pub fn installed_program(resource_folder: &Path) -> Result<BackendProgram, LaunchFailure> {
    let folder = plain_folder(resource_folder)?;
    let runtime = folder.join(RUNTIME_FOLDER);
    let script = runtime.join(BACKEND_FOLDER).join(BACKEND_FILE);
    Ok(BackendProgram {
        program: runtime.join(NODE_FILE),
        arguments: vec![script.into_os_string()],
    })
}

// A development build runs the backend's TypeScript source with the Node on PATH, as the
// repository's checks do. The tests use it in every profile.
#[cfg(any(debug_assertions, test))]
pub fn development_program() -> BackendProgram {
    let entry = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("backend")
        .join("src")
        .join("main.ts");
    BackendProgram {
        program: PathBuf::from("node"),
        arguments: vec![entry.into_os_string()],
    }
}

fn is_verbatim(path: &Path) -> bool {
    match path.components().next() {
        Some(Component::Prefix(prefix)) => prefix.kind().is_verbatim(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use std::os::windows::ffi::OsStringExt;

    use super::*;

    // Each ends in a segment named x, which no detail may hold.
    fn folders_with_no_plain_form() -> Vec<String> {
        let too_long = format!(r"\\?\C:\{}\x", "a".repeat(270));
        [
            r"\\?\UNC\server\share\x",
            r"\\?\Volume{b75e2c83-0000-0000-0000-602f00000000}\x",
            too_long.as_str(),
            r"\\?\C:\x\con",
            r"\\?\C:\x\ends with a dot.",
            r"\\?\C:\x\ends with a space ",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect()
    }

    #[test]
    fn plain_folder_keeps_a_plain_folder() {
        let folder = plain_folder(Path::new(r"C:\x")).expect("a plain folder was refused");
        assert_eq!(folder, Path::new(r"C:\x"));
    }

    #[test]
    fn plain_folder_takes_the_prefix_off_a_verbatim_disk_folder() {
        let folder =
            plain_folder(Path::new(r"\\?\C:\x")).expect("a verbatim disk folder was refused");
        assert_eq!(folder, Path::new(r"C:\x"));
    }

    #[test]
    fn plain_folder_refuses_a_folder_with_no_plain_form_without_its_path() {
        for folder in folders_with_no_plain_form() {
            let failure = plain_folder(Path::new(&folder)).expect_err(&folder);
            assert_eq!(failure.code, FailureCode::Program, "{folder}");
            assert_eq!(failure.detail, NO_PLAIN_FOLDER);
        }
    }

    #[test]
    fn folder_text_keeps_a_full_path_with_a_space_and_a_letter_outside_ascii() {
        let folder = r"C:\Users\Zoë Ann\神話";

        let text = folder_text(Path::new(folder), "service folder", FailureCode::Journal)
            .expect("a full path was refused");

        assert_eq!(text, folder);
    }

    #[test]
    fn folder_text_refuses_a_path_that_is_not_unicode_with_the_code_given() {
        let folder = PathBuf::from(OsString::from_wide(&[0xD800]));

        let failure = folder_text(&folder, "service folder", FailureCode::Journal)
            .expect_err("a path that is not Unicode was taken");

        assert_eq!(failure.code, FailureCode::Journal);
        assert_eq!(failure.detail, "the service folder is not Unicode text");
    }

    #[test]
    fn folder_text_refuses_a_path_that_is_not_full_without_it() {
        for folder in [r"x", r"\x", r"C:x"] {
            let failure = folder_text(Path::new(folder), "program's folder", FailureCode::Program)
                .expect_err(folder);
            assert_eq!(failure.code, FailureCode::Program, "{folder}");
            assert_eq!(failure.detail, "the program's folder is not a full path");
        }
    }

    #[test]
    fn a_plain_folder_is_kept() {
        let program = installed_program(Path::new(r"C:\x")).expect("a plain folder was refused");
        assert_eq!(program.program, Path::new(r"C:\x\runtime\node.exe"));
        assert_eq!(
            program.arguments,
            [OsString::from(r"C:\x\runtime\backend\backend.mjs")]
        );
    }

    #[test]
    fn a_verbatim_disk_folder_loses_its_prefix() {
        let program =
            installed_program(Path::new(r"\\?\C:\x")).expect("a verbatim disk folder was refused");
        assert_eq!(program.program, Path::new(r"C:\x\runtime\node.exe"));
        assert_eq!(
            program.arguments,
            [OsString::from(r"C:\x\runtime\backend\backend.mjs")]
        );
    }

    #[test]
    fn a_folder_with_no_plain_form_is_refused_without_its_path() {
        for folder in folders_with_no_plain_form() {
            let failure = installed_program(Path::new(&folder)).expect_err(&folder);
            assert_eq!(failure.code, FailureCode::Program, "{folder}");
            assert!(!failure.detail.contains(r"\x"), "{}", failure.detail);
        }
    }

    #[test]
    fn the_development_program_points_at_an_existing_entry() {
        let program = development_program();
        assert_eq!(program.program, Path::new("node"));
        let [entry] = program.arguments.as_slice() else {
            panic!("not one argument: {:?}", program.arguments);
        };
        let entry = Path::new(entry);
        assert!(entry.is_file(), "{}", entry.display());
    }
}
