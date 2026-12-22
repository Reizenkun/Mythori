import { type ChildProcessWithoutNullStreams, type StdioOptions, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { killTree } from '@mythori/system/processes/index.ts';
import { PORT_LINE_PREFIX } from '../src/tools/port-line.ts';

const ENTRY_PATH = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const FOLDERS_PREFIX = 'mythori-entry-';
const IS_WINDOWS = process.platform === 'win32';

/** A backend entry a test started, with all it has printed so far. */
interface EntryRun {
  child: ChildProcessWithoutNullStreams;
  /** Date.now() just before the entry was spawned. */
  spawnedAtMs: number;
  /** Date.now() when Node saw the entry exit; null while it runs. */
  exitSeenAtMs: number | null;
  hasOwnGroup: boolean;
  stdout: string;
  stderr: string;
  /** Resolves with the exit code once the process has ended and its output is read. */
  exited: Promise<number | null>;
}

/** What a test may add to the entry's start. */
interface EntryOptions {
  /** A module Node loads before the entry; the test sends it messages over a channel. */
  preload?: string;
  /**
   * Puts the entry at the head of a process group of its own where the system has groups, so that
   * endEntryTree also reaches what an entry that has already exited started.
   */
  hasOwnGroup?: boolean;
}

/** The two folders a launch line names, as full paths. */
interface EntryFolders {
  serviceFolder: string;
  programFolder: string;
}

const runs = new Set<EntryRun>();
// The temporary folders entryFolders made and removeEntryFolders has not removed yet.
const folders = new Set<string>();

/** Starts the backend's entry the way the shell does: Node running the TypeScript source. */
export function spawnEntry(options: EntryOptions = {}): EntryRun {
  const { preload, hasOwnGroup = false } = options;
  const nodeArguments =
    preload === undefined ? [ENTRY_PATH] : ['--import', pathToFileURL(preload).href, ENTRY_PATH];
  const stdio: StdioOptions = preload === undefined ? 'pipe' : ['pipe', 'pipe', 'pipe', 'ipc'];
  // The three streams are pipes either way. Node's types know it only for a stdio of three pipes,
  // and the channel the preload hears messages on is a fourth entry.
  const spawnedAtMs = Date.now();
  const child = spawn(process.execPath, nodeArguments, {
    stdio,
    windowsHide: true,
    // On Windows a detached program gets a console window instead of a group.
    detached: hasOwnGroup && !IS_WINDOWS,
  }) as ChildProcessWithoutNullStreams;
  const exited = new Promise<number | null>((resolve) => {
    child.once('close', (code) => {
      resolve(code);
    });
  });
  const run: EntryRun = {
    child,
    spawnedAtMs,
    exitSeenAtMs: null,
    hasOwnGroup,
    stdout: '',
    stderr: '',
    exited,
  };
  child.once('exit', () => {
    run.exitSeenAtMs = Date.now();
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    run.stdout += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    run.stderr += chunk;
  });
  runs.add(run);
  return run;
}

/** Starts the entry, writes it the launch line and waits for the port it reports. */
export async function startEntry(
  launchLine: string,
  options: EntryOptions = {},
): Promise<{ run: EntryRun; port: number }> {
  const run = spawnEntry(options);
  run.child.stdin.write(launchLine);
  const port = await readPort(run);
  return { run, port };
}

export async function readPort(run: EntryRun): Promise<number> {
  await waitForOutput(run, 'stdout', '\n');
  const firstLine = run.stdout.slice(0, run.stdout.indexOf('\n'));
  if (!firstLine.startsWith(PORT_LINE_PREFIX)) {
    throw new Error(`standard output begins with a line that is not the port line: ${firstLine}`);
  }
  return Number(firstLine.slice(PORT_LINE_PREFIX.length));
}

/** Resolves once the entry's standard error holds the text; the two streams arrive in any order. */
export function waitForStderr(run: EntryRun, text: string): Promise<void> {
  return waitForOutput(run, 'stderr', text);
}

/** Resolves with the entry's exit code; rejects with what it said if it has not ended in time. */
export function exitWithin(run: EntryRun, limitMs: number): Promise<number | null> {
  return within(run, run.exited, limitMs, 'did not end');
}

/** The port the entry reports; rejects with what it said when none comes in time. */
export function portWithin(run: EntryRun, limitMs: number): Promise<number> {
  return within(run, readPort(run), limitMs, 'gave no port');
}

/** waitForStderr under a limit. */
export function stderrWithin(run: EntryRun, text: string, limitMs: number): Promise<void> {
  return within(run, waitForStderr(run, text), limitMs, 'did not say what was waited for');
}

async function within<T>(
  run: EntryRun,
  waited: Promise<T>,
  limitMs: number,
  miss: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`the entry ${miss} within ${limitMs} ms; stderr:\n${run.stderr}`));
    }, limitMs);
  });
  try {
    return await Promise.race([waited, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Ends every entry started since the last call, each through its own child handle. */
export async function stopEntries(): Promise<void> {
  for (const run of runs) {
    run.child.kill();
    await run.exited;
  }
  runs.clear();
}

/**
 * Ends one entry with every process under it, also when the entry itself has already exited: off
 * Windows a database server it started could have outlived it. On Windows such a server ends with
 * the entry.
 */
export async function endEntryTree(run: EntryRun): Promise<void> {
  const { child, spawnedAtMs, hasOwnGroup } = run;
  const processId = child.pid;
  if (processId === undefined) {
    // The entry never started.
    return;
  }
  if (IS_WINDOWS) {
    await killTree({
      processId,
      spawnedAtMs,
      isRunning: () => run.exitSeenAtMs === null,
      exitSeenAtMs: () => run.exitSeenAtMs,
    });
  } else {
    if (!hasOwnGroup) {
      throw new Error(`the entry ${processId} was started without a process group of its own`);
    }
    killGroup(processId);
  }
  await run.exited;
  runs.delete(run);
}

// The group is signalled by its id after the entry may have exited. The id could name another
// group only if every member had ended and a new group leader got that number meanwhile.
function killGroup(groupId: number): void {
  try {
    process.kill(-groupId, 'SIGKILL');
  } catch (error) {
    const isGone = (error as NodeJS.ErrnoException).code === 'ESRCH';
    if (!isGone) {
      throw error;
    }
  }
}

/**
 * Makes a fresh temporary folder that holds an empty service folder and an empty program folder.
 * No record lies in them, so an entry given them starts no database.
 */
export async function entryFolders(): Promise<EntryFolders> {
  const root = await mkdtemp(join(tmpdir(), FOLDERS_PREFIX));
  // Noted before the next wait, so a failure below still leaves it to removeEntryFolders.
  folders.add(root);
  const serviceFolder = join(root, 'service');
  const programFolder = join(root, 'program');
  await mkdir(serviceFolder);
  await mkdir(programFolder);
  return { serviceFolder, programFolder };
}

/** Removes the folders entryFolders made; rejects naming a folder it could not remove. */
export async function removeEntryFolders(): Promise<void> {
  // Taken before the first wait: a folder made meanwhile stays noted for the next removal.
  for (const root of [...folders]) {
    try {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`the temporary folder ${root} could not be removed: ${reason}`);
    }
    folders.delete(root);
  }
}

function waitForOutput(run: EntryRun, stream: 'stdout' | 'stderr', text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const source = run.child[stream];
    const check = (): void => {
      if (run[stream].includes(text)) {
        source.off('data', check);
        resolve();
      }
    };
    source.on('data', check);
    check();
    run.exited.then(() => {
      source.off('data', check);
      reject(
        new Error(`the entry ended before its ${stream} held the text; stderr:\n${run.stderr}`),
      );
    });
  });
}
