import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Node starting the program from its sources takes a few seconds on a busy machine; the program
// itself needs one request and one event.
export const MACHINE_RUN_LIMIT_MS = 30_000;

const MS_PER_SECOND = 1000;
const PROGRAM_PATH = fileURLToPath(new URL('./machine-program.ts', import.meta.url));

interface MachineRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

const children = new Set<ChildProcessWithoutNullStreams>();

/** Runs the machine program to its end with this input; gives its exit code and output. */
export function runMachine(input: {
  baseUrl: string;
  token: string;
  contract: number;
}): Promise<MachineRun> {
  const child = spawn(process.execPath, [PROGRAM_PATH], { stdio: 'pipe', windowsHide: true });
  children.add(child);
  const run: MachineRun = { code: null, stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    run.stdout += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    run.stderr += chunk;
  });
  child.stdin.end(JSON.stringify(input));
  return new Promise((resolve, reject) => {
    let isOverLimit = false;
    // SIGKILL cannot be ignored and the program starts no children, so its close follows.
    const timer = setTimeout(() => {
      isOverLimit = true;
      child.kill('SIGKILL');
    }, MACHINE_RUN_LIMIT_MS);
    child.once('close', (code) => {
      clearTimeout(timer);
      children.delete(child);
      if (isOverLimit) {
        const limit = `${MACHINE_RUN_LIMIT_MS / MS_PER_SECOND} s`;
        reject(new Error(`the machine program did not end in ${limit}; stderr:\n${run.stderr}`));
        return;
      }
      resolve({ ...run, code });
    });
  });
}

/** Ends every machine program this helper started that is still running. */
export async function stopMachines(): Promise<void> {
  for (const child of children) {
    const closed = new Promise<void>((resolve) => {
      child.once('close', () => {
        resolve();
      });
    });
    child.kill('SIGKILL');
    await closed;
  }
  children.clear();
}
