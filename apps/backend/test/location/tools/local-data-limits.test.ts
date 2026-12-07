import type {
  FolderLook,
  FolderVerdict,
  RecordRead,
} from '@mythori/machine/src/data-folder/index.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  CHECK_LIMIT_MS,
  LOOK_LIMIT_MS,
  RECORD_LIMIT_MS,
  startLocalData,
} from '../../../src/location/tools/local-data.ts';
import type { ChooseOutcome, LocalData } from '../../../src/location/types/location.ts';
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
  REACHING_TEST_TIMEOUT_MS,
  reached,
  settle,
  TYPED,
  traces,
} from './fake-setup.ts';

// Each limit is met on the fake clock. Between the start of a limit and its end only the
// holder's call into a fake and promise reactions run: no real clock, file or process.

const LATE_ERROR = 'EIO: an answer after the limit';
const ACCEPTED: FolderVerdict = { ok: true, folder: FOLDER };
// A check is named by the text typed; a write, by the folder the check gave.
const CHECK_CALL = `the check of ${JSON.stringify(TYPED)}`;
const WRITE_CALL = `the write of the record for ${JSON.stringify(FOLDER)}`;
const CLOSING_NOTE = 'was recorded while the backend was closing';

type FakeSetup = ReturnType<typeof fakeSetup>;

/** A call the holder gave up on, with what it came to and the late answers the test may give. */
interface Silence {
  data: LocalData;
  result: unknown;
  answerLate(): void;
  rejectLate(): void;
}

interface LimitCase {
  what: string;
  result: unknown;
  /** The journal lines the call's late end writes: a call a choice gave up on tells its end. */
  endLines: number;
  reach(fake: FakeSetup): Promise<Silence>;
}

/** A call a choice of TYPED gave up on, with the journal lines and the refusal it brings. */
interface GivenUp {
  what: string;
  givenUpLine: string;
  /** What a choice of OTHER_FOLDER gets while the call still runs, and its journal line. */
  nextChoice: ChooseOutcome;
  nextChoiceLine: string;
  answeredLine: string;
  rejectedLine: string;
  reach(fake: FakeSetup): Promise<Silence>;
}

const expectNoUnhandledRejection = gatherUnhandledRejections();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

// The fake clock moves to one millisecond before the limit, where the promise still waits,
// then onto the limit, where it has settled.
async function crossLimit<T>(promise: Promise<T>, limitMs: number): Promise<T> {
  let isSettled = false;
  void promise.then(() => {
    isSettled = true;
  });
  await vi.advanceTimersByTimeAsync(limitMs - 1);
  await settle();
  expect(isSettled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await settle();
  expect(isSettled).toBe(true);
  return promise;
}

function silence<T>(
  data: LocalData,
  result: unknown,
  held: { answer: PromiseWithResolvers<T> },
  late: T,
): Silence {
  return {
    data,
    result,
    answerLate: () => held.answer.resolve(late),
    rejectLate: () => held.answer.reject(new Error(LATE_ERROR)),
  };
}

// The calls every fake got, without the journal: a call given up on tells its end there.
function calls(fake: FakeSetup): number[] {
  return traces(fake).slice(0, -1);
}

function endLine(call: string, end: string): string {
  return `backend: ${call} that was given up on has ended: ${end}\n`;
}

/** A choice of TYPED whose check answers only when the test says so, met at its limit. */
async function giveUpCheck(fake: FakeSetup) {
  const check = heldCall<FolderVerdict>();
  fake.checkDataFolder.mockImplementationOnce(check.fake);
  const data = await startLocalData(fake.setup);
  const outcome = data.choose(TYPED);
  await reached(check.called, 'the check of the folder');
  return { data, check, outcome: await crossLimit(outcome, CHECK_LIMIT_MS) };
}

async function reachSilentCheck(fake: FakeSetup): Promise<Silence> {
  const { data, check, outcome } = await giveUpCheck(fake);
  return silence(data, outcome, check, ACCEPTED);
}

async function reachSilentWrite(fake: FakeSetup): Promise<Silence> {
  const write = heldCall<void>();
  fake.recordChoice.mockImplementationOnce(write.fake);
  const data = await startLocalData(fake.setup);
  const outcome = data.choose(TYPED);
  await reached(write.called, "the record's write");
  return silence(data, await crossLimit(outcome, RECORD_LIMIT_MS), write, undefined);
}

const LIMIT_CASES: LimitCase[] = [
  {
    what: "the record's read",
    result: needed({ problem: 'record_unreadable', reason: 'no answer within 5 s' }),
    endLines: 0,
    async reach(fake) {
      const read = heldCall<RecordRead>();
      fake.readRecord.mockImplementation(read.fake);
      const started = startLocalData(fake.setup);
      await reached(read.called, "the record's read");
      const data = await crossLimit(started, RECORD_LIMIT_MS);
      return silence(data, data.location(), read, NAMED);
    },
  },
  {
    what: 'the look at the recorded folder',
    result: failed('the data folder gave no answer within 10 s'),
    endLines: 0,
    async reach(fake) {
      fake.state.record = NAMED;
      const look = heldCall<FolderLook>();
      fake.lookAtFolder.mockImplementation(look.fake);
      const started = startLocalData(fake.setup);
      await reached(look.called, 'the look at the recorded folder');
      const data = await crossLimit(started, LOOK_LIMIT_MS);
      return silence(data, data.location(), look, { kind: 'folder' });
    },
  },
  {
    what: 'the check of the folder',
    result: { kind: 'refused', problem: { code: 'not_checked', cause: 'no answer within 20 s' } },
    endLines: 1,
    reach: reachSilentCheck,
  },
  {
    what: "the record's write",
    result: { kind: 'not_recorded', cause: 'no answer within 5 s' },
    endLines: 1,
    reach: reachSilentWrite,
  },
];

const GIVEN_UP: GivenUp[] = [
  {
    what: 'a check',
    givenUpLine: `backend: ${CHECK_CALL} gave no answer within 20 s and is no longer waited for\n`,
    nextChoice: {
      kind: 'refused',
      problem: {
        code: 'not_checked',
        cause: `an earlier check of ${JSON.stringify(TYPED)} has not ended`,
      },
    },
    nextChoiceLine:
      `backend: the chosen folder ${JSON.stringify(OTHER_FOLDER)} is refused: not_checked: ` +
      `an earlier check of ${JSON.stringify(TYPED)} has not ended\n`,
    answeredLine: endLine(CHECK_CALL, 'it accepted the folder'),
    rejectedLine: endLine(CHECK_CALL, `it failed: ${LATE_ERROR}`),
    reach: reachSilentCheck,
  },
  {
    what: 'a write of the record',
    givenUpLine: `backend: ${WRITE_CALL} gave no answer within 5 s and is no longer waited for\n`,
    nextChoice: {
      kind: 'refused',
      problem: { code: 'not_checked', cause: 'an earlier write of the record has not ended' },
    },
    nextChoiceLine:
      `backend: the chosen folder ${JSON.stringify(OTHER_FOLDER)} is refused: not_checked: ` +
      'an earlier write of the record has not ended\n',
    answeredLine: endLine(WRITE_CALL, 'the record now names that folder'),
    rejectedLine: endLine(WRITE_CALL, `it failed: ${LATE_ERROR}`),
    reach: reachSilentWrite,
  },
];

describe('the limits of the calls into the file system', {
  timeout: REACHING_TEST_TIMEOUT_MS,
}, () => {
  test.each(LIMIT_CASES)('$what with no answer ends at its limit, not before', async (row) => {
    const fake = fakeSetup();
    const silent = await row.reach(fake);
    expect(silent.result).toEqual(row.result);
    expect(fake.open).not.toHaveBeenCalled();
  });

  test.each(LIMIT_CASES)('$what answering after its limit changes nothing', async (row) => {
    const fake = fakeSetup();
    const silent = await row.reach(fake);
    const answer = silent.data.location();
    const before = calls(fake);
    const linesBefore = fake.lines.length;
    silent.answerLate();
    await settle();
    expect(silent.data.location()).toEqual(answer);
    expect(calls(fake)).toEqual(before);
    expect(fake.lines).toHaveLength(linesBefore + row.endLines);
  });

  test.each(LIMIT_CASES)(
    '$what rejecting after its limit is no unhandled rejection',
    async (row) => {
      const fake = fakeSetup();
      const silent = await row.reach(fake);
      silent.rejectLate();
      await expectNoUnhandledRejection();
    },
  );

  test('a start whose calls answer before their limits leaves no timer', async () => {
    const fake = fakeSetup();
    fake.state.record = NAMED;
    const data = await startLocalData(fake.setup);
    await settle();
    expect(data.location()).toEqual({ state: 'ready', folder: FOLDER });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a check and a write that reject or answer before their limits leave no timer', async () => {
    const fake = fakeSetup();
    fake.checkDataFolder.mockRejectedValueOnce(new Error('EIO: i/o error'));
    fake.recordChoice.mockRejectedValueOnce(new Error('ENOSPC: no space left on device'));
    const data = await startLocalData(fake.setup);
    expect((await data.choose(TYPED)).kind).toBe('refused');
    expect(vi.getTimerCount()).toBe(0);
    expect((await data.choose(TYPED)).kind).toBe('not_recorded');
    expect(vi.getTimerCount()).toBe(0);
    expect((await data.choose(TYPED)).kind).toBe('opening');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a call a choice gave up on', { timeout: REACHING_TEST_TIMEOUT_MS }, () => {
  test.each(GIVEN_UP)(
    '$what given up on is told in the journal once, at its limit',
    async (row) => {
      const fake = fakeSetup();
      await row.reach(fake);
      expect(fake.lines.filter((line) => line === row.givenUpLine)).toHaveLength(1);
    },
  );

  test.each(GIVEN_UP)(
    'while $what given up on runs, a new choice is refused with that reason and calls nothing',
    async (row) => {
      const fake = fakeSetup();
      const silent = await row.reach(fake);
      const answer = silent.data.location();
      const before = calls(fake);
      expect(await silent.data.choose(OTHER_FOLDER)).toEqual(row.nextChoice);
      expect(calls(fake)).toEqual(before);
      expect(silent.data.location()).toEqual(answer);
      expect(fake.lines.at(-1)).toBe(row.nextChoiceLine);
    },
  );

  test.each(GIVEN_UP)(
    '$what given up on that then answers: its end is told, and a choice is taken again',
    async (row) => {
      const fake = fakeSetup();
      const silent = await row.reach(fake);
      const answer = silent.data.location();
      silent.answerLate();
      await settle();
      expect(fake.lines.at(-1)).toBe(row.answeredLine);
      expect(silent.data.location()).toEqual(answer);
      expect(fake.open).not.toHaveBeenCalled();
      expect(await silent.data.choose(TYPED)).toEqual({ kind: 'opening', folder: FOLDER });
    },
  );

  test.each(GIVEN_UP)(
    '$what given up on that then rejects: its reason is told, and a choice is taken again',
    async (row) => {
      const fake = fakeSetup();
      const silent = await row.reach(fake);
      silent.rejectLate();
      await settle();
      expect(fake.lines.at(-1)).toBe(row.rejectedLine);
      await expectNoUnhandledRejection();
      expect(await silent.data.choose(TYPED)).toEqual({ kind: 'opening', folder: FOLDER });
    },
  );

  test('a check given up on that then refuses the folder: its end names the code', async () => {
    const fake = fakeSetup();
    const { data, check } = await giveUpCheck(fake);
    check.answer.resolve({ ok: false, problem: { code: 'not_writable', cause: 'EPERM' } });
    await settle();
    expect(fake.lines.at(-1)).toBe(
      endLine(CHECK_CALL, 'it refused the folder: not_writable: EPERM'),
    );
    expect(data.location()).toEqual(needed(null));
    expect(fake.open).not.toHaveBeenCalled();
  });

  test.each(GIVEN_UP)(
    'close() while $what given up on runs does not wait; its late end only writes its line',
    async (row) => {
      const fake = fakeSetup();
      const silent = await row.reach(fake);
      let isClosed = false;
      void silent.data.close().then(() => {
        isClosed = true;
      });
      await settle();
      expect(isClosed).toBe(true);
      const answer = silent.data.location();
      const before = calls(fake);
      silent.answerLate();
      await settle();
      expect(fake.lines.at(-1)).toBe(row.answeredLine);
      expect(silent.data.location()).toEqual(answer);
      expect(calls(fake)).toEqual(before);
      expect(await silent.data.choose(TYPED)).toEqual(NOT_ASKED);
    },
  );

  test('a write given up on is named by the folder the check gave, not by the text typed', async () => {
    const fake = fakeSetup();
    const verdict: FolderVerdict = { ok: true, folder: FOLDER };
    fake.checkDataFolder.mockResolvedValueOnce(verdict);
    const write = heldCall<void>();
    fake.recordChoice.mockImplementationOnce(write.fake);
    const data = await startLocalData(fake.setup);
    const outcome = data.choose(TYPED);
    await reached(write.called, "the record's write");
    Object.assign(verdict, { folder: OTHER_FOLDER });
    await crossLimit(outcome, RECORD_LIMIT_MS);
    write.answer.resolve();
    await settle();
    expect(fake.lines.filter((line) => line.includes('the write of the record for'))).toEqual([
      `backend: ${WRITE_CALL} gave no answer within 5 s and is no longer waited for\n`,
      endLine(WRITE_CALL, 'the record now names that folder'),
    ]);
  });

  test('close() during a write that falls silent: not recorded at its limit, close() does not wait for the write', async () => {
    const fake = fakeSetup();
    const write = heldCall<void>();
    fake.recordChoice.mockImplementationOnce(write.fake);
    const data = await startLocalData(fake.setup);
    const outcome = data.choose(TYPED);
    await reached(write.called, "the record's write");
    let isClosed = false;
    void data.close().then(() => {
      isClosed = true;
    });
    const missed = { kind: 'not_recorded', cause: 'no answer within 5 s' };
    expect(await crossLimit(outcome, RECORD_LIMIT_MS)).toEqual(missed);
    await settle();
    expect(isClosed).toBe(true);
    write.answer.resolve();
    await settle();
    expect(fake.lines.at(-1)).toBe(endLine(WRITE_CALL, 'the record now names that folder'));
    expect(fake.lines.filter((line) => line.includes(CLOSING_NOTE))).toEqual([]);
    expect(fake.open).not.toHaveBeenCalled();
  });
});
