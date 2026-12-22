import { MACHINE_CONTRACT } from '@mythori/shared/contract/machine-link.ts';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { entryFolders, removeEntryFolders, startEntry, stopEntries } from '../start-entry.ts';
import { runMachine, stopMachines } from './run-machine.ts';

const TOKEN = 'e'.repeat(64);
const WRONG_TOKEN = 'f'.repeat(64);
const MASTER_KEY = 'b'.repeat(64);

// Two processes that Node starts from their sources, and the machine's own run limit.
const BOUNDARY_TIMEOUT_MS = 90_000;

// Made once for the file, before the first test, with the file's own folders.
let launchLine = '';

function linesOf(text: string): string[] {
  return text.split('\n').filter((line) => line !== '');
}

async function dataAddress(): Promise<string> {
  const { port } = await startEntry(launchLine);
  return `http://127.0.0.1:${port}`;
}

describe('data and the machine in two processes', { timeout: BOUNDARY_TIMEOUT_MS }, () => {
  beforeAll(async () => {
    const folders = await entryFolders();
    const launch = { token: TOKEN, windowOrigin: 'http://tauri.localhost', masterKey: MASTER_KEY };
    launchLine = `${JSON.stringify({ ...launch, ...folders })}\n`;
  });
  afterEach(async () => {
    await stopMachines();
    await stopEntries();
  });
  afterAll(async () => {
    await stopEntries();
    await removeEntryFolders();
  });

  test('a machine of the same contract is welcomed and hears a ping', async () => {
    const baseUrl = await dataAddress();
    const run = await runMachine({ baseUrl, token: TOKEN, contract: MACHINE_CONTRACT });
    const lines = linesOf(run.stdout);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('{"hello":{"compatible":true}}');
    expect(lines[1]).toMatch(/^\{"event":\{"type":"ping","at":\d+\}\}$/);
    expect(run.code).toBe(0);
    expect(run.stderr).toBe('');
  });

  test('a machine of a newer contract is told so and asks for no events', async () => {
    const baseUrl = await dataAddress();
    const run = await runMachine({ baseUrl, token: TOKEN, contract: MACHINE_CONTRACT + 1 });
    expect(linesOf(run.stdout)).toEqual([
      '{"hello":{"compatible":false,"reason":"machine_newer"}}',
    ]);
    expect(run.code).toBe(0);
  });

  test('a machine with a wrong token is refused, and no output repeats the token', async () => {
    const baseUrl = await dataAddress();
    const run = await runMachine({ baseUrl, token: WRONG_TOKEN, contract: MACHINE_CONTRACT });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('401 auth.token_invalid');
    expect(run.stdout).toBe('');
    expect(run.stderr).not.toContain(WRONG_TOKEN);
  });
});
