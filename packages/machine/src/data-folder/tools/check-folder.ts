import path from 'node:path';
import { existingAncestor } from '../system/folder-look.ts';
import { makeFolder, removeMade, tryWrite } from '../system/folder-write.ts';
import type {
  ExistingAncestor,
  FolderProblem,
  FolderVerdict,
  ProgramPlaces,
} from '../types/data-folder.ts';
import { folderForm, SYSTEM_FLAVOR } from './folder-form.ts';
import { isSameOrInside } from './inside.ts';

/**
 * Measured with the database: PostgreSQL's initdb works in a data folder of 212 characters and
 * fails from 218, counted in UTF-16 units. The reserve below 212 is an estimate, for files
 * PostgreSQL makes later.
 */
export const MAX_DATA_FOLDER_LENGTH = 180;
/**
 * The folder of the program's own Node and PostgreSQL; the same name as RUNTIME_FOLDER in the
 * shell's program.rs.
 */
export const RUNTIME_FOLDER = 'runtime';
export const DATA_SUBFOLDER = 'data';

// What a path with nothing standing on it, not even its root, is told by.
const NO_SUCH_PATH = 'ENOENT';
// What mkdir tells of a file that stands where the folder should be.
const TAKEN_BY_FILE = 'EEXIST';

type RealPlace = { ok: true; real: string } | { ok: false; cause: string };

/** The data folder the program offers at its first start: a subfolder of its own folder. */
export function defaultDataFolder(programFolder: string): string {
  return path.join(programFolder, DATA_SUBFOLDER);
}

/**
 * Whether the written folder may hold the program's data. Nothing is written before the folder
 * is known to stay out of the program's places; then it is made and a file is made in it.
 */
export async function checkDataFolder(text: string, places: ProgramPlaces): Promise<FolderVerdict> {
  // Read before the first wait: the caller's object may change while the disk is read.
  const { programFolder, serviceFolder } = places;
  const form = folderForm(text, SYSTEM_FLAVOR);
  if (!form.ok) {
    return refused({ code: form.problem });
  }
  const folder = form.folder;
  if (folder.length > MAX_DATA_FOLDER_LENGTH) {
    return refused({ code: 'too_long', limit: MAX_DATA_FOLDER_LENGTH });
  }
  const ancestor = await existingAncestor(folder);
  if (ancestor.kind !== 'found' || !ancestor.isFolder) {
    return refused(lookProblemOf(ancestor));
  }
  const real = realPathOf(ancestor);
  const placeProblem = await placeProblemOf(real, programFolder, serviceFolder);
  if (placeProblem !== null) {
    return refused(placeProblem);
  }
  const writeProblem = await writeProblemOf(folder);
  if (writeProblem !== null) {
    return refused(writeProblem);
  }
  return { ok: true, folder };
}

function refused(problem: FolderProblem): FolderVerdict {
  return { ok: false, problem };
}

// The deepest point that stands is no folder, or none could be read.
function lookProblemOf(ancestor: ExistingAncestor): FolderProblem {
  if (ancestor.kind === 'none') {
    return { code: 'not_writable', cause: NO_SUCH_PATH };
  }
  if (ancestor.kind === 'unread') {
    return { code: 'not_checked', cause: ancestor.cause };
  }
  return { code: 'not_a_folder' };
}

// The path as it will be once made: the real path of what stands, with the names still to make.
function realPathOf(found: { real: string; rest: string[] }): string {
  return path.join(found.real, ...found.rest);
}

// A place that does not stand yet is told by the real path of what stands above it.
async function realPlace(place: string): Promise<RealPlace> {
  const ancestor = await existingAncestor(place);
  if (ancestor.kind === 'none') {
    return { ok: false, cause: NO_SUCH_PATH };
  }
  if (ancestor.kind === 'unread') {
    return { ok: false, cause: ancestor.cause };
  }
  return { ok: true, real: realPathOf(ancestor) };
}

// The program's folder and its runtime folder first, then the shell's service folder, each by
// its real path. A folder inside the program's folder but outside runtime, as its data
// subfolder, is the program's to offer.
async function placeProblemOf(
  real: string,
  programFolder: string,
  serviceFolder: string,
): Promise<FolderProblem | null> {
  const program = await realPlace(programFolder);
  if (!program.ok) {
    return { code: 'not_checked', cause: program.cause };
  }
  const runtime = await realPlace(path.join(program.real, RUNTIME_FOLDER));
  if (!runtime.ok) {
    return { code: 'not_checked', cause: runtime.cause };
  }
  const isProgramFolder = isSameFolder(real, program.real) || isInside(real, runtime.real);
  if (isProgramFolder) {
    return { code: 'program_folder' };
  }
  const service = await realPlace(serviceFolder);
  if (!service.ok) {
    return { code: 'not_checked', cause: service.cause };
  }
  if (isInside(real, service.real)) {
    return { code: 'service_folder' };
  }
  return null;
}

function isInside(folder: string, parent: string): boolean {
  return isSameOrInside(folder, parent, SYSTEM_FLAVOR);
}

function isSameFolder(left: string, right: string): boolean {
  return isInside(left, right) && isInside(right, left);
}

// Folders this call made go again when no file can be made in them; one that stood stays.
async function writeProblemOf(folder: string): Promise<FolderProblem | null> {
  const made = await makeFolder(folder);
  if (!made.ok) {
    const isTakenByFile = made.cause === TAKEN_BY_FILE;
    return isTakenByFile ? { code: 'not_a_folder' } : { code: 'not_writable', cause: made.cause };
  }
  const written = await tryWrite(folder);
  if (written.ok) {
    return null;
  }
  if (made.firstMade !== null) {
    await removeMade(folder, made.firstMade);
  }
  return { code: 'not_writable', cause: written.cause };
}
