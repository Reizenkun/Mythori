/** Whose rules a path is read by: Windows', or those of every other system the program runs on. */
export type PathFlavor = 'win32' | 'posix';

/** Why a written path names no folder the program may take, told before the disk is read. */
export type FormProblem = 'not_absolute' | 'bad_name';

/** The folder a written path names, normalised, or why it names none. */
export type FolderForm = { ok: true; folder: string } | { ok: false; problem: FormProblem };

/** Why a folder cannot hold the program's data; `cause` is the file system's code, as EPERM. */
export type FolderProblem =
  | { code: 'not_absolute' }
  | { code: 'bad_name' }
  | { code: 'too_long'; limit: number }
  | { code: 'program_folder' }
  | { code: 'service_folder' }
  | { code: 'not_a_folder' }
  | { code: 'not_writable'; cause: string }
  | { code: 'not_checked'; cause: string };

/** A folder that stands and took a file, by its normalised path, or why it cannot hold the data. */
export type FolderVerdict = { ok: true; folder: string } | { ok: false; problem: FolderProblem };

/** The folders the data must stay out of. */
export interface ProgramPlaces {
  /** The installed program: an update replaces what lies in it, its runtime folder whole. */
  programFolder: string;
  /** The shell's service folder: the uninstaller's "delete app data" removes it. */
  serviceFolder: string;
}

/**
 * The deepest point of a path that stands, by its real path (links, junctions, letter case and
 * short names resolved), with the names below it that do not stand yet; `none` when not even the
 * root stands, `unread` when a look failed otherwise.
 */
export type ExistingAncestor =
  | { kind: 'found'; real: string; rest: string[]; isFolder: boolean }
  | { kind: 'none' }
  | { kind: 'unread'; cause: string };

/** A folder made with those above it, and the first of them this call made, if any. */
export type Made = { ok: true; firstMade: string | null } | { ok: false; cause: string };

/** Whether a file could be made in a folder. */
export type WriteTry = { ok: true } | { ok: false; cause: string };

/**
 * What the record in the service folder names, whether a folder stands there or not: `none` when
 * nothing is recorded, `unreadable` with the reason.
 */
export type RecordRead =
  | { kind: 'none' }
  | { kind: 'named'; folder: string }
  | { kind: 'unreadable'; reason: string };

/**
 * Whether a folder stands at a path: `absent` when nothing does, or something that is no folder;
 * `unread` with the code when the look itself failed, so a folder that cannot be looked at is
 * not taken for one that is gone.
 */
export type FolderLook =
  | { kind: 'folder' }
  | { kind: 'absent' }
  | { kind: 'unread'; cause: string };
