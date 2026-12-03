import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Node starting the program from its sources takes a few seconds on a busy machine; the program
// itself reads one line and one small file.
export const SERVICE_KEY_RUN_LIMIT_MS = 30_000;
/** The service key the stand-in stores: made up, never a real one. */
export const MADE_UP_SERVICE_KEY = 'sk-made-up-for-the-restart-test-0000';

const MS_PER_SECOND = 1000;
const PROGRAM_PATH = fileURLToPath(new URL('./service-key-program.ts', import.meta.url));

interface ServiceKeyRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

const children = new Set<ChildProcessWithoutNullStreams>();

/**
 * Runs the stand-in backend to its end: it gets the launch line, then the end of its input. The
 * environment and the extra arguments are the run's own, so a test can plant the key in them.
 */
export function runServiceKeyProgram(input: {
  launchLine: string;
  cipherPath: string;
  env?: NodeJS.ProcessEnv;
  extraArguments?: string[];
}): Promise<ServiceKeyRun> {
  const programArguments = [PROGRAM_PATH, input.cipherPath, ...(input.extraArguments ?? [])];
  const child = spawn(process.execPath, programArguments, {
    stdio: 'pipe',
    windowsHide: true,
    env: input.env ?? process.env,
  });
  children.add(child);
  const run: ServiceKeyRun = { code: null, stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    run.stdout += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    run.stderr += chunk;
  });
  child.stdin.end(input.launchLine);
  return new Promise((resolve, reject) => {
    let isOverLimit = false;
    // SIGKILL cannot be ignored and the program starts no children, so its close follows.
    const timer = setTimeout(() => {
      isOverLimit = true;
      child.kill('SIGKILL');
    }, SERVICE_KEY_RUN_LIMIT_MS);
    child.once('close', (code) => {
      clearTimeout(timer);
      children.delete(child);
      if (isOverLimit) {
        const limit = `${SERVICE_KEY_RUN_LIMIT_MS / MS_PER_SECOND} s`;
        reject(new Error(`the stand-in backend did not end in ${limit}`));
        return;
      }
      resolve({ ...run, code });
    });
  });
}

/** Ends every stand-in this helper started that is still running. */
export async function stopServiceKeyPrograms(): Promise<void> {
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
