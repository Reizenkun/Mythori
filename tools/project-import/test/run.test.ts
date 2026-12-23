import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import {
  buildEarlierFile,
  FIRST_PROJECT,
} from '@mythori/machine/src/earlier-projects/test/earlier-file.ts';
import {
  removeTemporaryFolders,
  temporaryFolder,
} from '@mythori/machine/src/test-temporary-folder/index.ts';
import { afterEach, expect, test } from 'vitest';

const RUN = fileURLToPath(new URL('../src/run.ts', import.meta.url));

// The start of a process that loads the sources of three packages, on a machine that is busy.
const PROCESS_LIMIT_MS = 60_000;

afterEach(removeTemporaryFolders);

/** Runs the tool as npm does, called from the folder. */
async function processRun(args: readonly string[], calledFrom: string) {
  const child = spawn(process.execPath, [RUN, ...args], {
    env: { ...process.env, INIT_CWD: calledFrom },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: PROCESS_LIMIT_MS,
    windowsHide: true,
  });
  const ended = once(child, 'exit');
  const [said, faults, [code]] = await Promise.all([text(child.stdout), text(child.stderr), ended]);
  return { said, faults, code };
}

test('ends with 2 at a wrong argument', { timeout: PROCESS_LIMIT_MS }, async () => {
  const { said, faults, code } = await processRun([], await temporaryFolder());
  expect({ said, code }).toEqual({ said: '', code: 2 });
  expect(faults).toContain('Name the file of the earlier projects with --from.');
});

test.runIf(process.platform === 'win32')(
  'lists the projects of a file named from the folder it was called in',
  { timeout: PROCESS_LIMIT_MS },
  async () => {
    const folder = await temporaryFolder();
    buildEarlierFile(join(folder, 'app.db'));
    const { said, code } = await processRun(['--from', 'app.db', '--list'], folder);
    expect(code).toBe(0);
    expect(said).toContain(FIRST_PROJECT);
  },
);
