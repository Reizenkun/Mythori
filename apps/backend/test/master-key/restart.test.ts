import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { portLine } from '../../src/tools/port-line.ts';
import { entryFolders, removeEntryFolders } from '../start-entry.ts';
import {
  MADE_UP_SERVICE_KEY,
  runServiceKeyProgram,
  SERVICE_KEY_RUN_LIMIT_MS,
  stopServiceKeyPrograms,
} from './run-service-key-program.ts';

const TOKEN = 'c'.repeat(64);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const MASTER_KEY = 'e2a6c10b7f493e8d25c0a71f6b3e9d4c825be0c93a174f6d28e1b7a04c9f3d58';
const OTHER_MASTER_KEY = '174f6d28e1b7a04c9f3d58e2a6c10b7f493e8d25c0a71f6b3e9d4c825be0c93a';
const CIPHER_FILE = 'service-key.cipher';
const STAND_IN_PORT = 49152;
// Two runs one after the other, each within the runner's own limit.
const RESTART_TIMEOUT_MS = 2 * SERVICE_KEY_RUN_LIMIT_MS + 10_000;

const STORED = 'stand-in: service key stored\n';
const READ = 'stand-in: service key read\n';
const NOT_AUTHENTIC = 'stand-in: service key not read: not_authentic\n';
const NOT_IN_ENVIRONMENT = 'stand-in: master key in the environment: no\n';
const IN_ENVIRONMENT = 'stand-in: master key in the environment: yes\n';
const NOT_IN_COMMAND_LINE = 'stand-in: master key in the command line: no\n';
const IN_COMMAND_LINE = 'stand-in: master key in the command line: yes\n';

interface Output {
  code: number | null;
  stdout: string;
  stderr: string;
}

const folders: string[] = [];
// Made once for the file, before the first test; every launch line names them.
let launchFolders: { serviceFolder: string; programFolder: string };

function launchLine(masterKey: string): string {
  return `${JSON.stringify({ token: TOKEN, windowOrigin: WINDOW_ORIGIN, masterKey, ...launchFolders })}\n`;
}

async function newCipherPath(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mythori-restart-'));
  folders.push(folder);
  return join(folder, CIPHER_FILE);
}

// A boolean, so a failure does not print the output that holds a key.
function holdsAKey(run: Output): boolean {
  const output = `${run.stdout}${run.stderr}`.toLowerCase();
  const keys = [MASTER_KEY, OTHER_MASTER_KEY, MADE_UP_SERVICE_KEY.toLowerCase()];
  return keys.some((key) => output.includes(key));
}

async function runWith(masterKey: string, cipherPath: string): Promise<Output> {
  const run = await runServiceKeyProgram({ launchLine: launchLine(masterKey), cipherPath });
  expect(run.code).toBe(0);
  expect(holdsAKey(run)).toBe(false);
  return run;
}

describe('a service key across two starts of a backend', { timeout: RESTART_TIMEOUT_MS }, () => {
  beforeAll(async () => {
    launchFolders = await entryFolders();
  });
  afterEach(async () => {
    await stopServiceKeyPrograms();
    for (const folder of folders.splice(0)) {
      await rm(folder, { recursive: true, force: true });
    }
  });
  afterAll(async () => {
    await stopServiceKeyPrograms();
    await removeEntryFolders();
  });

  test('a service key stored on the first start is read on the second with the same key', async () => {
    const cipherPath = await newCipherPath();
    const first = await runWith(MASTER_KEY, cipherPath);
    const second = await runWith(MASTER_KEY, cipherPath);
    expect(first.stderr).toContain(STORED);
    expect(first.stdout).toBe(portLine(STAND_IN_PORT));
    expect(second.stderr).toContain(READ);
  });

  test('another master key cannot read the service key', async () => {
    const cipherPath = await newCipherPath();
    await runWith(MASTER_KEY, cipherPath);
    const second = await runWith(OTHER_MASTER_KEY, cipherPath);
    expect(second.stderr).toContain(NOT_AUTHENTIC);
  });

  test('the key reaches the backend by neither the environment nor the command line', async () => {
    const run = await runWith(MASTER_KEY, await newCipherPath());
    expect(run.stderr).toContain(NOT_IN_ENVIRONMENT);
    expect(run.stderr).toContain(NOT_IN_COMMAND_LINE);
  });

  test('a key planted in the environment is found there', async () => {
    const run = await runServiceKeyProgram({
      launchLine: launchLine(MASTER_KEY),
      cipherPath: await newCipherPath(),
      env: { ...process.env, MYTHORI_PLANTED_KEY: MASTER_KEY },
    });
    expect(run.code).toBe(0);
    expect(holdsAKey(run)).toBe(false);
    expect(run.stderr).toContain(IN_ENVIRONMENT);
    expect(run.stderr).toContain(NOT_IN_COMMAND_LINE);
  });

  test('a key planted on the command line is found there', async () => {
    const run = await runServiceKeyProgram({
      launchLine: launchLine(MASTER_KEY),
      cipherPath: await newCipherPath(),
      extraArguments: [MASTER_KEY],
    });
    expect(run.code).toBe(0);
    expect(holdsAKey(run)).toBe(false);
    expect(run.stderr).toContain(NOT_IN_ENVIRONMENT);
    expect(run.stderr).toContain(IN_COMMAND_LINE);
  });

  test('a line without the master key ends the start with code 1 and the reason', async () => {
    const line = `${JSON.stringify({ token: TOKEN, windowOrigin: WINDOW_ORIGIN, ...launchFolders })}\n`;
    const run = await runServiceKeyProgram({ launchLine: line, cipherPath: await newCipherPath() });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      'stand-in: cannot start: the launch line holds no master key of 64 hexadecimal characters\n',
    );
    expect(run.stdout).toBe('');
  });
});
