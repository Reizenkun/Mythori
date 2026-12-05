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
import type { LocalData } from '../../../src/types/location.ts';
import {
  FOLDER,
  failed,
  fakeSetup,
  gatherUnhandledRejections,
  heldCall,
  NAMED,
  NOT_ASKED,
  needed,
  REACHING_TEST_TIMEOUT_MS,
  reached,
  settle,
  TYPED,
  traces,
} from './fake-setup.ts';

// Each limit is met on the fake clock. Between the start of a limit and its end only the
// holder's call into a fake and promise reactions run: no real clock, file or process.

const LATE_ERROR = 'EIO: an answer after the limit';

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

const LIMIT_CASES: LimitCase[] = [
  {
    what: "the record's read",
    result: needed({ problem: 'record_unreadable', reason: 'no answer within 5 s' }),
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
    async reach(fake) {
      const check = heldCall<FolderVerdict>();
      fake.checkDataFolder.mockImplementation(check.fake);
      const data = await startLocalData(fake.setup);
      const outcome = data.choose(TYPED);
      await reached(check.called, 'the check of the folder');
      const late = { ok: true, folder: FOLDER } as const;
      return silence(data, await crossLimit(outcome, CHECK_LIMIT_MS), check, late);
    },
  },
  {
    what: "the record's write",
    result: { kind: 'not_recorded', cause: 'no answer within 5 s' },
    async reach(fake) {
      const write = heldCall<void>();
      fake.recordChoice.mockImplementation(write.fake);
      const data = await startLocalData(fake.setup);
      const outcome = data.choose(TYPED);
      await reached(write.called, "the record's write");
      return silence(data, await crossLimit(outcome, RECORD_LIMIT_MS), write, undefined);
    },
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
    const before = traces(fake);
    silent.answerLate();
    await settle();
    expect(silent.data.location()).toEqual(answer);
    expect(traces(fake)).toEqual(before);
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

  test('after a check given up on, a choice is not asked until that check ends', async () => {
    const fake = fakeSetup();
    const check = heldCall<FolderVerdict>();
    fake.checkDataFolder.mockImplementationOnce(check.fake);
    const data = await startLocalData(fake.setup);
    const first = data.choose(TYPED);
    await reached(check.called, 'the check of the folder');
    await vi.advanceTimersByTimeAsync(CHECK_LIMIT_MS);
    expect((await first).kind).toBe('refused');
    expect(await data.choose(TYPED)).toEqual(NOT_ASKED);
    check.answer.resolve({ ok: true, folder: FOLDER });
    await settle();
    expect(await data.choose(TYPED)).toEqual({ kind: 'opening', folder: FOLDER });
    expect(fake.checkDataFolder).toHaveBeenCalledTimes(2);
  });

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
