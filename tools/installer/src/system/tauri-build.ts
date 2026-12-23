import { spawn } from 'node:child_process';
import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  killTree,
  reasonText,
  startError,
  type TreeRoot,
} from '@mythori/system/processes/index.ts';
import type { TreeEntry } from '../types/stage.ts';
import { listTree } from './stage-folder.ts';

/** How long the bundler's build may take. */
export const TAURI_BUILD_LIMIT_MS = 1_800_000;

const SETUP_FILE_END = '-setup.exe';
const STDERR = 2;

/**
 * Runs a program in a folder to its end, its output on this process's standard error. One that
 * does not end in time is ended with every process it started, and on Windows one that fails too.
 */
export function runBuild(
  program: string,
  args: readonly string[],
  folder: string,
  limitMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    // Read before the spawn: no process of the build is older than this.
    const spawnedAtMs = Date.now();
    // Standard output belongs to the report of the build.
    const child = spawn(program, args, {
      cwd: folder,
      stdio: ['ignore', STDERR, STDERR],
      windowsHide: true,
    });
    child.on('error', (error) => {
      reject(startError(program, error));
    });
    const processId = child.pid;
    if (processId === undefined) {
      // It did not start, and the error above says why.
      return;
    }

    let exitSeenAtMs: number | null = null;
    let isPastLimit = false;
    const root: TreeRoot = {
      processId,
      spawnedAtMs,
      isRunning: () => exitSeenAtMs === null,
      exitSeenAtMs: () => exitSeenAtMs,
    };

    /** Ends what is left of the build and fails with the reason, or with why something is left. */
    const failAfterKill = async (reason: string, left: string): Promise<void> => {
      try {
        await killTree(root);
      } catch (error) {
        reject(new Error(`${left}: ${reasonText(error)}`, { cause: error }));
        return;
      }
      reject(new Error(reason));
    };

    const timer = setTimeout(() => {
      isPastLimit = true;
      const late = `the installer build (process ${processId}) did not end within ${limitMs} ms`;
      failAfterKill(`${late} and its processes were ended`, `${late}, and could not all be ended`);
    }, limitMs);

    child.on('exit', (code, signal) => {
      exitSeenAtMs = Date.now();
      // Past the limit the end of the program is the kill's work, and that kill settles.
      if (isPastLimit) {
        return;
      }
      // Before any wait, so that the limit starts no second kill.
      clearTimeout(timer);
      if (code === 0) {
        resolve();
        return;
      }
      const ending =
        code === null ? `was ended by the signal ${signal}` : `exited with code ${code}`;
      const reason = `the installer build ${ending}`;
      failAfterKill(reason, `${reason}, and its processes could not all be ended`);
    });
  });
}

/** The failure of a look at the path, with the reason it failed for. */
export function readFailure(path: string, error: unknown): Error {
  return new Error(`${path} could not be read: ${reasonText(error)}`, { cause: error });
}

/** What a look at the path gives, or null when nothing is there; any other failure throws. */
async function nullWhenMissing<T>(path: string, look: Promise<T>): Promise<T | null> {
  try {
    return await look;
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    if (isMissing) {
      return null;
    }
    throw readFailure(path, error);
  }
}

/** The one file in the folder whose name ends with -setup.exe and that is not older than sinceMs. */
export async function newSetupFile(folder: string, sinceMs: number): Promise<string> {
  const entries = await nullWhenMissing(folder, readdir(folder, { withFileTypes: true }));
  const found: string[] = [];
  for (const entry of entries ?? []) {
    if (!entry.isFile() || !entry.name.endsWith(SETUP_FILE_END)) {
      continue;
    }
    const path = join(folder, entry.name);
    const stats = await nullWhenMissing(path, stat(path));
    if (stats !== null && stats.mtimeMs >= sinceMs) {
      found.push(path);
    }
  }
  const [setupFile] = found;
  if (setupFile === undefined || found.length > 1) {
    throw new Error(`${found.length} new setup files in ${folder}, and one was expected`);
  }
  return setupFile;
}

/** The text of the script the bundler wrote, which must not be older than sinceMs. */
export async function builtScript(path: string, sinceMs: number): Promise<string> {
  const stats = await nullWhenMissing(path, stat(path));
  const text = await nullWhenMissing(path, readFile(path, 'utf8'));
  if (stats === null || text === null) {
    throw new Error(
      `the bundler's script is not at ${path}; another target folder set for cargo moves it`,
    );
  }
  if (stats.mtimeMs < sinceMs) {
    throw new Error(`the script at ${path} is older than this build`);
  }
  return text;
}

/** What lies below a folder; null when the folder is not there. */
export async function treeOrNull(folder: string): Promise<TreeEntry[] | null> {
  // Looked at on its own: the listing also says "not there" of a file that goes while it is read.
  const stats = await nullWhenMissing(folder, lstat(folder));
  if (stats === null) {
    return null;
  }
  try {
    return await listTree(folder);
  } catch (error) {
    throw readFailure(folder, error);
  }
}

/**
 * What %LOCALAPPDATA%\tauri holds; null when there is no such folder. The bundler asks Windows for
 * this folder, and the variable names the same one unless someone changed it for this console.
 */
export async function profileTools(): Promise<TreeEntry[] | null> {
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData === undefined || localAppData === '') {
    throw new Error("LOCALAPPDATA is not set, so the user's profile cannot be checked");
  }
  return await treeOrNull(join(localAppData, 'tauri'));
}

/** The version in the package.json of the installed @tauri-apps/cli, whose tauri.js the build runs. */
export async function bundlerVersion(): Promise<string> {
  try {
    const path = createRequire(import.meta.url).resolve('@tauri-apps/cli/package.json');
    const { version }: { version?: unknown } = JSON.parse(await readFile(path, 'utf8'));
    if (typeof version !== 'string') {
      throw new Error(`${path} names no version`);
    }
    return version;
  } catch (error) {
    const why = `the installed bundler's release could not be read: ${reasonText(error)}`;
    throw new Error(why, { cause: error });
  }
}

function isSameEntry(before: TreeEntry | undefined, after: TreeEntry | undefined): boolean {
  return (
    before?.isFolder === after?.isFolder &&
    before?.bytes === after?.bytes &&
    before?.mtimeNs === after?.mtimeNs
  );
}

/** The first path, in sorted order, at which two listings differ in kind, size or time, or null. */
export function firstDifference(
  before: readonly TreeEntry[],
  after: readonly TreeEntry[],
): string | null {
  const earlier = new Map(before.map((entry) => [entry.path, entry]));
  const later = new Map(after.map((entry) => [entry.path, entry]));
  const paths = [...new Set([...earlier.keys(), ...later.keys()])].sort();
  return paths.find((path) => !isSameEntry(earlier.get(path), later.get(path))) ?? null;
}
