import type { Stats } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { reasonText } from '@mythori/system/processes/index.ts';
import {
  LICENCE_FOLDER,
  OWN_ENTRIES,
  RUNTIME_FOLDER,
  STAGE_MARK,
  STAGE_MARK_TEXT,
  STAGE_REPORT,
} from '../tools/layout.ts';
import type { TreeEntry } from '../types/stage.ts';

const FOREIGN_NAMES_TOLD = 5;

/**
 * How long a refused removal is tried again, counted from its first refusal: a virus scanner holds
 * a fresh file for a moment, and a program that runs from the stage holds its file for good.
 */
export const REMOVAL_WINDOW_MS = 2_000;
const REMOVAL_PAUSE_MS = 200;
const LEFT_TOLD = 5;

/** What stands at the path itself, a link not followed; null when nothing does. */
async function lookAt(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    if (isMissing) {
      return null;
    }
    throw error;
  }
}

/** The files and the empty folders at the path, for a person to read. */
async function leftAt(path: string): Promise<string> {
  let left: string[];
  try {
    const stats = await lookAt(path);
    const tree = stats?.isDirectory() ? await listTree(path) : [];
    const holders = new Set(tree.map((entry) => posix.dirname(entry.path)));
    left = tree.map((entry) => entry.path).filter((below) => !holders.has(below));
  } catch (error) {
    return `what is still there could not be listed: ${reasonText(error)}`;
  }
  const named = left.length === 0 ? ['.'] : left;
  return `still there, ${named.length}: ${named.slice(0, LEFT_TOLD).join(', ')}`;
}

/**
 * Removes the file, or the folder with all below it; nothing there is no error. A refusal is tried
 * again for windowMs after the first one, then told with what is still there.
 */
export async function removeTree(
  path: string,
  windowMs: number = REMOVAL_WINDOW_MS,
): Promise<void> {
  let firstRefusedAt: number | null = null;
  while (true) {
    try {
      // Node's own retries wait anew at each level of folders: a file held six folders down took
      // minutes to be told.
      await rm(path, { recursive: true, force: true, maxRetries: 0 });
      return;
    } catch (error) {
      const now = performance.now();
      firstRefusedAt ??= now;
      if (now - firstRefusedAt >= windowMs) {
        const left = await leftAt(path);
        throw new Error(`could not remove ${path}: ${reasonText(error)}; ${left}`, {
          cause: error,
        });
      }
    }
    await delay(REMOVAL_PAUSE_MS);
  }
}

async function isMarked(stageFolder: string): Promise<boolean> {
  const mark = join(stageFolder, STAGE_MARK);
  const stats = await lookAt(mark);
  if (stats === null || !stats.isFile()) {
    return false;
  }
  // A build cut off while it wrote the mark leaves a beginning of the text.
  return STAGE_MARK_TEXT.startsWith(await readFile(mark, 'utf8'));
}

/**
 * Why the folder may not be emptied, or null when it may: it is not there, it is empty, or it is a
 * stage of this tool with nothing else in it. Only reads.
 */
export async function stageFolderRefusal(stageFolder: string): Promise<string | null> {
  const stats = await lookAt(stageFolder);
  if (stats === null) {
    return null;
  }
  if (!stats.isDirectory()) {
    return `the stage folder ${stageFolder} is not a folder`;
  }
  const names = await readdir(stageFolder);
  if (names.length === 0) {
    return null;
  }
  if (!(await isMarked(stageFolder))) {
    return `the folder ${stageFolder} is not empty and is not a stage: it has no ${STAGE_MARK} of this tool`;
  }
  const foreign = names.filter((name) => !OWN_ENTRIES.some((own) => own === name));
  if (foreign.length > 0) {
    const told = foreign.slice(0, FOREIGN_NAMES_TOLD).join(', ');
    return `the stage folder ${stageFolder} holds what is not the stage's: ${told}`;
  }
  return null;
}

/** Leaves the folder with its mark alone; makes it when it is not there. */
export async function emptyStageFolder(stageFolder: string): Promise<void> {
  const refusal = await stageFolderRefusal(stageFolder);
  if (refusal !== null) {
    throw new Error(refusal);
  }
  await mkdir(stageFolder, { recursive: true });
  // First of all, so a build cut off at any later point leaves a folder the next one may empty.
  await writeFile(join(stageFolder, STAGE_MARK), STAGE_MARK_TEXT);
  // Before what it tells of: a stage half removed must not look whole.
  await removeTree(join(stageFolder, STAGE_REPORT));
  await removeTree(join(stageFolder, RUNTIME_FOLDER));
  await removeTree(join(stageFolder, LICENCE_FOLDER));
}

/** Every file and folder below the folder, sorted by path; a link is not followed. */
export async function listTree(folder: string): Promise<TreeEntry[]> {
  const tree: TreeEntry[] = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const stats = await lstat(path, { bigint: true });
    const isFolder = stats.isDirectory();
    tree.push({
      path: relative(folder, path).replaceAll(sep, '/'),
      isFolder,
      isFile: stats.isFile(),
      bytes: isFolder ? 0 : Number(stats.size),
      mtimeNs: stats.mtimeNs,
    });
  }
  return tree.sort((left, right) => (left.path < right.path ? -1 : 1));
}
