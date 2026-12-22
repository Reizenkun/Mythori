import { setTimeout as delay } from 'node:timers/promises';
import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { portLine } from '../src/tools/port-line.ts';
import {
  entryFolders,
  removeEntryFolders,
  spawnEntry,
  startEntry,
  stopEntries,
  waitForStderr,
} from './start-entry.ts';

const TOKEN = 'd'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const MASTER_KEY = '9f3d58e2a6c10b7f493e8d25c0a71f6b3e9d4c825be0c93a174f6d28e1b7a04c';
const LISTENING = 'backend: listening on';

// How long the entry must outlive the end of its standard input to count as staying up.
const STAY_UP_MS = 1000;

// One start of the entry from its sources was measured at about 54 s beside two busy loops for
// each logical processor and six other test files; three of these tests ran past 30 s on a busier
// machine. But for the pause above, nothing here waits on a clock: the child's exit ends every
// wait.
const START_TIMEOUT_MS = 240_000;

// Made once for the file, before the first test; every launch line names them.
let folders: { serviceFolder: string; programFolder: string };
let launchLine = '';

function askHealth(port: number, headers: Record<string, string>): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/health`, { headers });
}

describe('the backend entry', { timeout: START_TIMEOUT_MS }, () => {
  beforeAll(async () => {
    folders = await entryFolders();
    const launch = { token: TOKEN, windowOrigin: WINDOW_ORIGIN, masterKey: MASTER_KEY, ...folders };
    launchLine = `${JSON.stringify(launch)}\n`;
  });
  afterEach(stopEntries);
  afterAll(async () => {
    await stopEntries();
    await removeEntryFolders();
  });

  test('writes the port line to standard output and nothing else', async () => {
    const { run, port } = await startEntry(launchLine);
    const answer = await askHealth(port, { [LAUNCH_TOKEN_HEADER]: TOKEN });
    expect(answer.status).toBe(200);
    expect(run.stdout).toBe(portLine(port));
  });

  test('answers on the reported port with the token and refuses without it', async () => {
    const { port } = await startEntry(launchLine);
    const withToken = await askHealth(port, { [LAUNCH_TOKEN_HEADER]: TOKEN });
    const withoutToken = await askHealth(port, {});
    expect(withToken.status).toBe(200);
    expect(withoutToken.status).toBe(401);
  });

  test('exits with code 1 and says why when standard input ends before the line', async () => {
    const run = spawnEntry();
    run.child.stdin.end();
    expect(await run.exited).toBe(1);
    expect(run.stderr).toContain(
      'backend: cannot start: standard input ended before the launch line\n',
    );
  });

  test('exits with code 1 on a malformed line without printing any of it', async () => {
    const secret = 'k3y-7q9z';
    const run = spawnEntry();
    run.child.stdin.write(`${secret}\n`);
    expect(await run.exited).toBe(1);
    expect(run.stderr).toContain('backend: cannot start: the launch line is not JSON\n');
    expect(run.stderr).not.toContain(secret);
    expect(run.stdout).toBe('');
  });

  test('exits with code 1 on a line without the master key without printing any of it', async () => {
    const run = spawnEntry();
    run.child.stdin.write(
      `${JSON.stringify({ token: TOKEN, windowOrigin: WINDOW_ORIGIN, ...folders })}\n`,
    );
    expect(await run.exited).toBe(1);
    expect(run.stderr).toContain(
      'backend: cannot start: the launch line holds no master key of 64 hexadecimal characters\n',
    );
    expect(run.stderr).not.toContain(TOKEN);
    expect(run.stderr).not.toContain(WINDOW_ORIGIN);
    expect(run.stdout).toBe('');
  });

  test('keeps running when standard input ends after the line was read', async () => {
    const { run, port } = await startEntry(launchLine);
    run.child.stdin.end();
    await delay(STAY_UP_MS);
    expect(run.child.exitCode).toBeNull();
    expect(run.child.signalCode).toBeNull();
    const answer = await askHealth(port, { [LAUNCH_TOKEN_HEADER]: TOKEN });
    expect(answer.status).toBe(200);
  });

  test('says on standard error where it listens', async () => {
    const { run, port } = await startEntry(launchLine);
    await waitForStderr(run, `${LISTENING} `);
    expect(run.stderr).toContain(`${LISTENING} 127.0.0.1:${port}\n`);
  });

  test('does not print the token or the master key on standard error', async () => {
    const { run, port } = await startEntry(launchLine);
    await waitForStderr(run, LISTENING);
    await askHealth(port, { [LAUNCH_TOKEN_HEADER]: TOKEN });
    expect(run.stderr).not.toContain(TOKEN);
    // A boolean, so a failure does not print the output that holds the key.
    expect(run.stderr.includes(MASTER_KEY)).toBe(false);
  });
});
