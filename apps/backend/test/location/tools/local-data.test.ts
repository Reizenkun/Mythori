import type {
  FolderProblem,
  FolderVerdict,
  RecordRead,
} from '@mythori/machine/src/data-folder/index.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import { describe, expect, test } from 'vitest';
import { startLocalData } from '../../../src/location/tools/local-data.ts';
import type { LocalData, LocalDataSetup } from '../../../src/location/types/location.ts';
import type { OpenData } from '../../../src/types/open-data.ts';
import {
  FOLDER,
  failed,
  fakeSetup,
  gatherUnhandledRejections,
  heldCall,
  NAMED,
  NOT_ASKED,
  needed,
  OTHER_FOLDER,
  PLACES,
  REACHING_TEST_TIMEOUT_MS,
  reached,
  SERVICE_FOLDER,
  settle,
  TYPED,
  traces,
} from './fake-setup.ts';

const CLOSED = 'the database is closed';
const JOURNAL_LINE = /^backend: [^\n]*\n$/;
// The line of a choice whose record was written while close() was asked.
const CLOSING_NOTE = 'was recorded while the backend was closing';
const RECORDED_WHILE_CLOSING = `backend: the choice of ${JSON.stringify(FOLDER)} ${CLOSING_NOTE}: the next start opens it\n`;

type Folders = LocalDataSetup['folders'];

const expectNoUnhandledRejection = gatherUnhandledRejections();

function expectOneJournalLine(lines: string[]): void {
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(JOURNAL_LINE);
}

function closingNotes(lines: string[]): string[] {
  return lines.filter((line) => line.includes(CLOSING_NOTE));
}

/** A holder whose database is open, from a choice of FOLDER. */
async function readyData(fake: ReturnType<typeof fakeSetup>): Promise<LocalData> {
  const data = await startLocalData(fake.setup);
  await data.choose(TYPED);
  await settle();
  expect(data.location()).toEqual({ state: 'ready', folder: FOLDER });
  return data;
}

describe('the start', () => {
  const START_CASES: Array<{
    name: string;
    read: Folders['readRecord'];
    look?: Folders['lookAtFolder'];
    answer: LocationAnswer;
  }> = [
    { name: 'no record', read: async () => ({ kind: 'none' }), answer: needed(null) },
    {
      name: 'an unreadable record',
      read: async () => ({ kind: 'unreadable', reason: 'data-folder.json is not JSON' }),
      answer: needed({ problem: 'record_unreadable', reason: 'data-folder.json is not JSON' }),
    },
    {
      name: 'a read of the record that rejects',
      read: () => Promise.reject(new Error('EIO: i/o error')),
      answer: needed({ problem: 'record_unreadable', reason: 'EIO: i/o error' }),
    },
    {
      name: 'a record whose folder is absent',
      read: async () => NAMED,
      look: async () => ({ kind: 'absent' }),
      answer: needed({ problem: 'folder_missing', folder: FOLDER }),
    },
    {
      name: 'a look that answers unread',
      read: async () => NAMED,
      look: async () => ({ kind: 'unread', cause: 'EPERM' }),
      answer: failed('the data folder could not be looked at: EPERM'),
    },
    {
      name: 'a look that rejects',
      read: async () => NAMED,
      look: () => Promise.reject(new Error('EBUSY: resource busy')),
      answer: failed('the data folder could not be looked at: EBUSY: resource busy'),
    },
  ];

  test.each(START_CASES)('$name: $answer.state, no database, one journal line', async (row) => {
    const fake = fakeSetup();
    fake.readRecord.mockImplementation(row.read);
    if (row.look !== undefined) {
      fake.lookAtFolder.mockImplementation(row.look);
    }
    const data = await startLocalData(fake.setup);
    expect(data.location()).toEqual(row.answer);
    expect(data.database()).toBeNull();
    expect(fake.open).not.toHaveBeenCalled();
    expectOneJournalLine(fake.lines);
  });

  test('a record whose folder stands: opening, then ready, with one journal line', async () => {
    const fake = fakeSetup();
    fake.state.record = NAMED;
    const opened = heldCall<OpenData>();
    fake.open.mockImplementation(opened.fake);
    const data = await startLocalData(fake.setup);
    expect(data.location()).toEqual({ state: 'opening', folder: FOLDER });
    expect(data.database()).toBeNull();
    expect(fake.readRecord.mock.calls).toEqual([[SERVICE_FOLDER]]);
    expect(fake.lookAtFolder.mock.calls).toEqual([[FOLDER]]);
    expect(fake.open.mock.calls).toEqual([[{ dataFolder: FOLDER, onLog: fake.journal }]]);
    expect(fake.open.mock.calls[0]?.[0].onLog).toBe(fake.journal);
    opened.answer.resolve(fake.database);
    await settle();
    expect(data.location()).toEqual({ state: 'ready', folder: FOLDER });
    expect(data.database()).toBe(fake.database);
    expectOneJournalLine(fake.lines);
  });

  test('a setup changed after the start is not read: the holder keeps what it was given', async () => {
    const fake = fakeSetup();
    const read = heldCall<RecordRead>();
    fake.readRecord.mockImplementation(read.fake);
    const started = startLocalData(fake.setup);
    const stranger = fakeSetup();
    Object.assign(fake.setup, {
      serviceFolder: OTHER_FOLDER,
      programFolder: OTHER_FOLDER,
      journal: stranger.journal,
      open: stranger.open,
    });
    Object.assign(fake.setup.folders, stranger.setup.folders);
    read.answer.resolve({ kind: 'none' });
    const data = await started;
    expect(data.location()).toEqual(needed(null));
    expect(await data.choose(TYPED)).toEqual({ kind: 'opening', folder: FOLDER });
    expect(fake.checkDataFolder.mock.calls).toEqual([[TYPED, PLACES]]);
    expect(fake.recordChoice.mock.calls).toEqual([[SERVICE_FOLDER, FOLDER]]);
    expect(fake.open.mock.calls).toEqual([[{ dataFolder: FOLDER, onLog: fake.journal }]]);
    expect(traces(stranger)).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe('a choice', { timeout: REACHING_TEST_TIMEOUT_MS }, () => {
  const PROBLEMS: Record<FolderProblem['code'], FolderProblem> = {
    not_absolute: { code: 'not_absolute' },
    bad_name: { code: 'bad_name' },
    too_long: { code: 'too_long', limit: 180 },
    program_folder: { code: 'program_folder' },
    service_folder: { code: 'service_folder' },
    not_a_folder: { code: 'not_a_folder' },
    not_writable: { code: 'not_writable', cause: 'EPERM' },
    not_checked: { code: 'not_checked', cause: 'EIO' },
  };
  // How the journal names each problem above: its code, then its cause or its limit.
  const PROBLEM_TEXTS: Record<FolderProblem['code'], string> = {
    not_absolute: 'not_absolute',
    bad_name: 'bad_name',
    too_long: 'too_long: over 180 characters',
    program_folder: 'program_folder',
    service_folder: 'service_folder',
    not_a_folder: 'not_a_folder',
    not_writable: 'not_writable: EPERM',
    not_checked: 'not_checked: EIO',
  };

  test('an accepted folder is recorded before its database opens, by the folder the check gave', async () => {
    const fake = fakeSetup();
    const opened = heldCall<OpenData>();
    fake.open.mockImplementation(() => {
      fake.recordsAtOpen.push(fake.state.record);
      return opened.fake();
    });
    const data = await startLocalData(fake.setup);
    expect(await data.choose(TYPED)).toEqual({ kind: 'opening', folder: FOLDER });
    expect(data.location()).toEqual({ state: 'opening', folder: FOLDER });
    expect(fake.checkDataFolder.mock.calls).toEqual([[TYPED, PLACES]]);
    expect(fake.recordChoice.mock.calls).toEqual([[SERVICE_FOLDER, FOLDER]]);
    expect(fake.recordsAtOpen).toEqual([NAMED]);
    expect(fake.open.mock.calls).toEqual([[{ dataFolder: FOLDER, onLog: fake.journal }]]);
    opened.answer.resolve(fake.database);
    await settle();
    expect(data.location()).toEqual({ state: 'ready', folder: FOLDER });
    expect(data.database()).toBe(fake.database);
  });

  test.each(Object.values(PROBLEMS))(
    'a refusal with $code leaves the state, the record and the database alone',
    async (problem) => {
      const fake = fakeSetup();
      fake.checkDataFolder.mockResolvedValue({ ok: false, problem });
      const data = await startLocalData(fake.setup);
      expect(await data.choose(TYPED)).toEqual({ kind: 'refused', problem });
      expect(data.location()).toEqual(needed(null));
      expect(fake.recordChoice).not.toHaveBeenCalled();
      expect(fake.open).not.toHaveBeenCalled();
    },
  );

  test('a check that rejects refuses the folder as not checked, with the reason', async () => {
    const fake = fakeSetup();
    fake.checkDataFolder.mockRejectedValue(new Error('EIO: i/o error'));
    const data = await startLocalData(fake.setup);
    const problem = { code: 'not_checked', cause: 'EIO: i/o error' };
    expect(await data.choose(TYPED)).toEqual({ kind: 'refused', problem });
    expect(data.location()).toEqual(needed(null));
    expect(fake.recordChoice).not.toHaveBeenCalled();
    expect(fake.open).not.toHaveBeenCalled();
  });

  test('a record that cannot be written: not recorded, and the database is not opened', async () => {
    const fake = fakeSetup();
    fake.recordChoice.mockRejectedValue(new Error('ENOSPC: no space left on device'));
    const data = await startLocalData(fake.setup);
    const outcome = { kind: 'not_recorded', cause: 'ENOSPC: no space left on device' };
    expect(await data.choose(TYPED)).toEqual(outcome);
    expect(data.location()).toEqual(needed(null));
    expect(fake.open).not.toHaveBeenCalled();
  });

  test('a database that does not open: failed with the reason, told in the journal', async () => {
    const fake = fakeSetup();
    fake.open.mockRejectedValue(new Error('initdb ended with code 1'));
    const data = await startLocalData(fake.setup);
    expect(await data.choose(TYPED)).toEqual({ kind: 'opening', folder: FOLDER });
    await settle();
    expect(data.location()).toEqual(failed('initdb ended with code 1'));
    expect(data.database()).toBeNull();
    // The start's line, the choice's opening line, then the line of the failure.
    expect(fake.lines).toHaveLength(3);
    expect(fake.lines[2]).toMatch(JOURNAL_LINE);
    expect(fake.lines[2]).toContain(': initdb ended with code 1\n');
  });

  test.each([
    { name: 'another folder', second: OTHER_FOLDER },
    { name: 'the same folder', second: FOLDER },
  ])('after a database that did not open, a choice of $name is taken', async ({ second }) => {
    const fake = fakeSetup();
    fake.open.mockRejectedValueOnce(new Error('initdb ended with code 1'));
    fake.checkDataFolder
      .mockResolvedValueOnce({ ok: true, folder: FOLDER })
      .mockResolvedValueOnce({ ok: true, folder: second });
    const data = await startLocalData(fake.setup);
    await data.choose(TYPED);
    await settle();
    expect(data.location().state).toBe('failed');
    expect(await data.choose(second)).toEqual({ kind: 'opening', folder: second });
    await settle();
    expect(data.location()).toEqual({ state: 'ready', folder: second });
    expect(fake.open.mock.calls.map(([setup]) => setup.dataFolder)).toEqual([FOLDER, second]);
  });

  test('after a start whose folder could not be looked at, a choice is taken', async () => {
    const fake = fakeSetup();
    fake.state.record = NAMED;
    fake.lookAtFolder.mockResolvedValue({ kind: 'unread', cause: 'EPERM' });
    const data = await startLocalData(fake.setup);
    expect(data.location().state).toBe('failed');
    expect(await data.choose(TYPED)).toEqual({ kind: 'opening', folder: FOLDER });
    await settle();
    expect(data.location()).toEqual({ state: 'ready', folder: FOLDER });
  });

  test('a second choice while the first is checked is not asked; the database opens once', async () => {
    const fake = fakeSetup();
    const check = heldCall<FolderVerdict>();
    fake.checkDataFolder.mockImplementationOnce(check.fake);
    const data = await startLocalData(fake.setup);
    const first = data.choose(TYPED);
    expect(await data.choose(OTHER_FOLDER)).toEqual(NOT_ASKED);
    check.answer.resolve({ ok: true, folder: FOLDER });
    expect(await first).toEqual({ kind: 'opening', folder: FOLDER });
    await settle();
    expect(fake.checkDataFolder).toHaveBeenCalledTimes(1);
    expect(fake.open).toHaveBeenCalledTimes(1);
  });

  test('a choice while the database opens and one while it is ready are not asked', async () => {
    const fake = fakeSetup();
    const opened = heldCall<OpenData>();
    fake.open.mockImplementation(opened.fake);
    const data = await startLocalData(fake.setup);
    await data.choose(TYPED);
    expect(await data.choose(OTHER_FOLDER)).toEqual(NOT_ASKED);
    opened.answer.resolve(fake.database);
    await settle();
    expect(data.location().state).toBe('ready');
    expect(await data.choose(OTHER_FOLDER)).toEqual(NOT_ASKED);
    expect(fake.checkDataFolder).toHaveBeenCalledTimes(1);
    expect(fake.open).toHaveBeenCalledTimes(1);
  });

  test('an open that throws at once: failed with the reason, no unhandled rejection', async () => {
    const fake = fakeSetup();
    fake.open.mockImplementation(() => {
      throw new Error('spawn EPERM');
    });
    const data = await startLocalData(fake.setup);
    await data.choose(TYPED);
    await settle();
    expect(data.location()).toEqual(failed('spawn EPERM'));
    await expectNoUnhandledRejection();
  });

  test.each(Object.values(PROBLEMS))(
    'a refusal with $code is told in one journal line',
    async (problem) => {
      const fake = fakeSetup();
      fake.checkDataFolder.mockResolvedValue({ ok: false, problem });
      const data = await startLocalData(fake.setup);
      const linesBefore = fake.lines.length;
      await data.choose(TYPED);
      const line = `backend: the chosen folder ${JSON.stringify(TYPED)} is refused: ${PROBLEM_TEXTS[problem.code]}\n`;
      expect(fake.lines.slice(linesBefore)).toEqual([line]);
    },
  );

  test('a folder text holding a newline is refused in one journal line', async () => {
    const fake = fakeSetup();
    fake.checkDataFolder.mockResolvedValue({ ok: false, problem: { code: 'bad_name' } });
    const data = await startLocalData(fake.setup);
    const linesBefore = fake.lines.length;
    await data.choose(`${FOLDER}\nbackend: a line the journal must not get`);
    const added = fake.lines.slice(linesBefore);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatch(JOURNAL_LINE);
  });

  test('a record that cannot be written is told in one journal line', async () => {
    const fake = fakeSetup();
    fake.recordChoice.mockRejectedValue(new Error('ENOSPC: no space left on device'));
    const data = await startLocalData(fake.setup);
    const linesBefore = fake.lines.length;
    await data.choose(TYPED);
    const line = `backend: the choice of ${JSON.stringify(TYPED)} is not recorded: ENOSPC: no space left on device\n`;
    expect(fake.lines.slice(linesBefore)).toEqual([line]);
  });

  test('a choice taken is told in one journal line, by the folder the check gave', async () => {
    const fake = fakeSetup();
    const data = await startLocalData(fake.setup);
    const linesBefore = fake.lines.length;
    await data.choose(TYPED);
    await settle();
    expect(fake.lines.slice(linesBefore)).toEqual([`backend: opening the database in ${FOLDER}\n`]);
  });

  test('a verdict changed while the record is written is not read again', async () => {
    const fake = fakeSetup();
    const verdict: FolderVerdict = { ok: true, folder: FOLDER };
    fake.checkDataFolder.mockResolvedValue(verdict);
    const write = heldCall<void>();
    fake.recordChoice.mockImplementation(write.fake);
    const data = await startLocalData(fake.setup);
    const outcome = data.choose(TYPED);
    await reached(write.called, "the record's write");
    Object.assign(verdict, { folder: OTHER_FOLDER });
    write.answer.resolve();
    expect(await outcome).toEqual({ kind: 'opening', folder: FOLDER });
    expect(fake.open.mock.calls[0]?.[0].dataFolder).toBe(FOLDER);
  });
});

describe('stopLoop()', { timeout: REACHING_TEST_TIMEOUT_MS }, () => {
  test('resolves at once with no database open, before a choice and while one opens', async () => {
    const fake = fakeSetup();
    fake.open.mockImplementation(heldCall<OpenData>().fake);
    const data = await startLocalData(fake.setup);
    await data.stopLoop();
    await data.choose(TYPED);
    expect(data.location()).toEqual({ state: 'opening', folder: FOLDER });
    await data.stopLoop();
    expect(fake.database.stopLoop).not.toHaveBeenCalled();
  });

  test("asks the open data's loop, waits for its end, and leaves the database open", async () => {
    const fake = fakeSetup();
    const stopping = heldCall<void>();
    fake.database.stopLoop.mockImplementation(stopping.fake);
    const data = await readyData(fake);
    let hasStopped = false;
    const stopped = data.stopLoop().then(() => {
      hasStopped = true;
    });
    await settle();
    expect(fake.database.stopLoop).toHaveBeenCalledTimes(1);
    expect(hasStopped).toBe(false);
    stopping.answer.resolve();
    await stopped;
    expect(data.database()).toBe(fake.database);
    expect(fake.database.close).not.toHaveBeenCalled();
  });
});

describe('close()', { timeout: REACHING_TEST_TIMEOUT_MS }, () => {
  test('while the database opens: the database that arrives is closed, never ready', async () => {
    const fake = fakeSetup();
    const opened = heldCall<OpenData>();
    fake.open.mockImplementation(opened.fake);
    const closing = heldCall<void>();
    fake.database.close.mockImplementation(closing.fake);
    const data = await startLocalData(fake.setup);
    await data.choose(TYPED);
    const closed = data.close();
    expect(data.location()).toEqual(failed(CLOSED));
    opened.answer.resolve(fake.database);
    await reached(closing.called, "the database's close");
    expect(data.location()).toEqual(failed(CLOSED));
    expect(data.database()).toBeNull();
    closing.answer.resolve();
    await closed;
    expect(fake.database.close).toHaveBeenCalledTimes(1);
    expect(data.location()).toEqual(failed(CLOSED));
  });

  test('when ready: the database is closed once; then failed as closed, with no database', async () => {
    const fake = fakeSetup();
    const data = await readyData(fake);
    await data.close();
    expect(fake.database.close).toHaveBeenCalledTimes(1);
    expect(data.location()).toEqual(failed(CLOSED));
    expect(data.database()).toBeNull();
  });

  test("a second close() returns the first one's promise and closes nothing more", async () => {
    const fake = fakeSetup();
    const data = await readyData(fake);
    const first = data.close();
    expect(data.close()).toBe(first);
    await first;
    expect(data.close()).toBe(first);
    expect(fake.database.close).toHaveBeenCalledTimes(1);
  });

  test('with nothing open: resolves, the needed answer stays, a choice is not asked', async () => {
    const fake = fakeSetup();
    const data = await startLocalData(fake.setup);
    await data.close();
    expect(data.location()).toEqual(needed(null));
    expect(await data.choose(TYPED)).toEqual(NOT_ASKED);
    expect(fake.checkDataFolder).not.toHaveBeenCalled();
  });

  test("rejects with the database's own error", async () => {
    const fake = fakeSetup();
    const error = new Error('the server did not stop in order');
    fake.database.close.mockRejectedValue(error);
    const data = await readyData(fake);
    await expect(data.close()).rejects.toBe(error);
  });

  test('an open that rejects after close(): close() resolves, the journal tells it', async () => {
    const fake = fakeSetup();
    const opened = heldCall<OpenData>();
    fake.open.mockImplementation(opened.fake);
    const data = await startLocalData(fake.setup);
    await data.choose(TYPED);
    const closed = data.close();
    opened.answer.reject(new Error('initdb ended with code 1'));
    await closed;
    expect(data.location()).toEqual(failed(CLOSED));
    expect(fake.lines.at(-1)).toContain(': initdb ended with code 1\n');
    expect(fake.database.close).not.toHaveBeenCalled();
    await expectNoUnhandledRejection();
  });

  test('during the check: close() waits for it; the folder is neither recorded nor opened', async () => {
    const fake = fakeSetup();
    const check = heldCall<FolderVerdict>();
    fake.checkDataFolder.mockImplementation(check.fake);
    const data = await startLocalData(fake.setup);
    const outcome = data.choose(TYPED);
    await reached(check.called, 'the check of the folder');
    let isClosed = false;
    const closed = data.close().then(() => {
      isClosed = true;
    });
    await settle();
    expect(isClosed).toBe(false);
    check.answer.resolve({ ok: true, folder: FOLDER });
    expect(await outcome).toEqual(NOT_ASKED);
    await closed;
    expect(fake.recordChoice).not.toHaveBeenCalled();
    expect(fake.open).not.toHaveBeenCalled();
    expect(closingNotes(fake.lines)).toEqual([]);
  });

  test("during the record's write: close() waits for it; the record is told, nothing opens", async () => {
    const fake = fakeSetup();
    const verdict: FolderVerdict = { ok: true, folder: FOLDER };
    fake.checkDataFolder.mockResolvedValue(verdict);
    const write = heldCall<void>();
    fake.recordChoice.mockImplementation(write.fake);
    const data = await startLocalData(fake.setup);
    const outcome = data.choose(TYPED);
    await reached(write.called, "the record's write");
    let isClosed = false;
    const closed = data.close().then(() => {
      isClosed = true;
    });
    await settle();
    expect(isClosed).toBe(false);
    // The line names the folder the check gave, not the verdict as it is after the write.
    Object.assign(verdict, { folder: OTHER_FOLDER });
    write.answer.resolve();
    expect(await outcome).toEqual(NOT_ASKED);
    expect(fake.open).not.toHaveBeenCalled();
    expect(closingNotes(fake.lines)).toEqual([RECORDED_WHILE_CLOSING]);
    await closed;
  });

  test('during a check that then refuses: the refusal is the answer and is told', async () => {
    const fake = fakeSetup();
    const check = heldCall<FolderVerdict>();
    fake.checkDataFolder.mockImplementation(check.fake);
    const data = await startLocalData(fake.setup);
    const outcome = data.choose(TYPED);
    await reached(check.called, 'the check of the folder');
    const closed = data.close();
    const problem: FolderProblem = { code: 'not_writable', cause: 'EPERM' };
    check.answer.resolve({ ok: false, problem });
    expect(await outcome).toEqual({ kind: 'refused', problem });
    const refusal = `backend: the chosen folder ${JSON.stringify(TYPED)} is refused: not_writable: EPERM\n`;
    expect(fake.lines.at(-1)).toBe(refusal);
    expect(closingNotes(fake.lines)).toEqual([]);
    await closed;
    expect(fake.recordChoice).not.toHaveBeenCalled();
  });

  test("during a record's write that then fails: not recorded, with the reason", async () => {
    const fake = fakeSetup();
    const write = heldCall<void>();
    fake.recordChoice.mockImplementation(write.fake);
    const data = await startLocalData(fake.setup);
    const outcome = data.choose(TYPED);
    await reached(write.called, "the record's write");
    const closed = data.close();
    const cause = 'ENOSPC: no space left on device';
    write.answer.reject(new Error(cause));
    expect(await outcome).toEqual({ kind: 'not_recorded', cause });
    expect(closingNotes(fake.lines)).toEqual([]);
    await closed;
    expect(fake.open).not.toHaveBeenCalled();
  });
});
