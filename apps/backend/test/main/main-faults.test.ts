import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  entryFolders,
  exitWithin,
  removeEntryFolders,
  startEntry,
  stopEntries,
} from '../start-entry.ts';

const TOKEN = 'd'.repeat(64);
const MASTER_KEY = 'c'.repeat(64);
const PRELOAD = fileURLToPath(new URL('./fault-preload.ts', import.meta.url));

// The texts test/main/fault-preload.ts throws. It is not imported here: loading it makes the
// process that loads it listen for messages.
const MARKER = 'fault-marker-5e2c9a';
const SECRET = 'fault-secret-81d4f0';

// The last line of Node's own report of an error nothing caught.
const NODE_REPORT_END = 'Node.js v';

// The entry journals a fault and ends within milliseconds; the limit gives a busy machine room
// and ends a hung entry with what it said.
const EXIT_LIMIT_MS = 10_000;
// A start of the entry from its sources, measured at about 54 s on a loaded machine, then the
// exit, which has the limit above.
const TEST_LIMIT_MS = 240_000;

// Made once for the file, before the first test, with the file's own folders.
let launchLine = '';

describe('a fault nothing in the entry catches', { timeout: TEST_LIMIT_MS }, () => {
  beforeAll(async () => {
    const folders = await entryFolders();
    const launch = { token: TOKEN, windowOrigin: 'http://tauri.localhost', masterKey: MASTER_KEY };
    launchLine = `${JSON.stringify({ ...launch, ...folders })}\n`;
  });
  afterEach(stopEntries);
  afterAll(async () => {
    await stopEntries();
    await removeEntryFolders();
  });

  test("an uncaught exception ends the entry with 70 and its record, without Node's own report", async () => {
    const { run } = await startEntry(launchLine, { preload: PRELOAD });
    run.child.send('exception');
    expect(await exitWithin(run, EXIT_LIMIT_MS)).toBe(70);
    expect(run.stderr).toContain('backend: ended by an uncaught exception at ');
    expect(run.stderr).toContain(MARKER);
    expect(run.stderr).not.toContain(NODE_REPORT_END);
  });

  test('an unhandled rejection ends the entry with 70 and its record', async () => {
    const { run } = await startEntry(launchLine, { preload: PRELOAD });
    run.child.send('rejection');
    expect(await exitWithin(run, EXIT_LIMIT_MS)).toBe(70);
    expect(run.stderr).toContain('backend: ended by an unhandled rejection at ');
    expect(run.stderr).toContain(MARKER);
  });

  test('a thrown null ends the entry with 70 and a record of its kind', async () => {
    const { run } = await startEntry(launchLine, { preload: PRELOAD });
    run.child.send('null');
    expect(await exitWithin(run, EXIT_LIMIT_MS)).toBe(70);
    expect(run.stderr).toContain('backend: ended by an uncaught exception at ');
    expect(run.stderr).toContain('\n  a thrown null\n');
  });

  test("an error's other fields stay out of the record", async () => {
    const { run } = await startEntry(launchLine, { preload: PRELOAD });
    run.child.send('secret');
    expect(await exitWithin(run, EXIT_LIMIT_MS)).toBe(70);
    expect(run.stderr).toContain('backend: ended by an uncaught exception at ');
    expect(run.stderr).not.toContain(SECRET);
  });

  test('a journal whose reader has left ends the entry with 74', async () => {
    const { run } = await startEntry(launchLine, { preload: PRELOAD });
    run.child.stderr.destroy();
    run.child.send('journal');
    expect(await exitWithin(run, EXIT_LIMIT_MS)).toBe(74);
  });
});
