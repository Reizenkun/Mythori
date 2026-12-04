use std::path::PathBuf;

// A debug build's folder lies beside the installed copy's, under its name with this ending.
pub const DEBUG_FOLDER_SUFFIX: &str = ".debug";

// The folder of the journal and the master key when none is named. A debug build keeps out of the
// installed copy's folder, so a development run never makes or reads the key that guards the
// user's stored service keys. A folder with no name has no such neighbour: it gives none, and never
// the installed folder in its place.
pub fn default_service_folder(installed: PathBuf, is_debug_build: bool) -> Option<PathBuf> {
    if !is_debug_build {
        return Some(installed);
    }
    let mut name = installed.file_name()?.to_owned();
    name.push(DEBUG_FOLDER_SUFFIX);
    Some(installed.with_file_name(name))
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;

    const INSTALLED: &str = r"C:\Users\u\AppData\Local\app.mythori.desktop";
    const INSTALLED_WITH_SEPARATOR: &str = r"C:\Users\u\AppData\Local\app.mythori.desktop\";
    const DEBUG: &str = r"C:\Users\u\AppData\Local\app.mythori.desktop.debug";

    #[test]
    fn a_debug_build_keeps_a_folder_beside_the_installed_one() {
        let installed = PathBuf::from(INSTALLED);

        let folder = default_service_folder(installed.clone(), true).expect("no folder was given");

        assert_eq!(folder, Path::new(DEBUG));
        assert_eq!(folder.parent(), installed.parent());
        assert_ne!(folder, installed);
        assert!(!folder.starts_with(&installed));
    }

    #[test]
    fn a_build_for_users_keeps_the_installed_folder() {
        let folder = default_service_folder(PathBuf::from(INSTALLED), false);

        assert_eq!(folder, Some(PathBuf::from(INSTALLED)));
    }

    #[test]
    fn a_trailing_separator_still_gives_the_folder_beside_the_installed_one() {
        let folder = default_service_folder(PathBuf::from(INSTALLED_WITH_SEPARATOR), true);

        assert_eq!(folder, Some(PathBuf::from(DEBUG)));
    }

    #[test]
    fn a_folder_with_no_name_gives_no_debug_folder() {
        let folder = default_service_folder(PathBuf::from(r"C:\"), true);

        assert_eq!(folder, None);
    }
}
