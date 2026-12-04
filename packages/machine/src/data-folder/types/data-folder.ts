/** Whose rules a path is read by: Windows', or those of every other system the program runs on. */
export type PathFlavor = 'win32' | 'posix';

/** Why a written path names no folder the program may take, told before the disk is read. */
export type FormProblem = 'not_absolute' | 'bad_name';

/** The folder a written path names, normalised, or why it names none. */
export type FolderForm = { ok: true; folder: string } | { ok: false; problem: FormProblem };
