import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PORT_LINE_PREFIX } from '../src/port-line.ts';

const ENTRY_PATH = fileURLToPath(new URL('../src/main.ts', import.meta.url));

/** A backend entry a test started, with all it has printed so far. */
interface EntryRun {
  child: ChildProcessWithoutNullStreams;
  stdout: string;
  stderr: string;
  /** Resolves with the exit code once the process has ended and its output is read. */
  exited: Promise<number | null>;
}

const runs = new Set<EntryRun>();

/** Starts the backend's entry the way the shell does: Node running the TypeScript source. */
export function spawnEntry(): EntryRun {
  const child = spawn(process.execPath, [ENTRY_PATH], { stdio: 'pipe', windowsHide: true });
  const exited = new Promise<number | null>((resolve) => {
    child.once('close', (code) => {
      resolve(code);
    });
  });
  const run: EntryRun = { child, stdout: '', stderr: '', exited };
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
export async function startEntry(launchLine: string): Promise<{ run: EntryRun; port: number }> {
  const run = spawnEntry();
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

/** Ends every entry started since the last call, each through its own child handle. */
export async function stopEntries(): Promise<void> {
  for (const run of runs) {
    run.child.kill();
    await run.exited;
  }
  runs.clear();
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
