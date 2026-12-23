import type {
  RunAction,
  RunSnapshot,
  RunState,
  RunStateAnswer,
} from '@mythori/shared/types/runs.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { REREAD_GAP_MS } from '../../../../lib/tools/events/index.ts';
import type { ApiAnswer } from '../../../../lib/types/api.ts';
import type { Trouble } from '../../../../lib/types/trouble.ts';
import { createWork } from '../../tools/work.svelte.ts';
import { pass } from '../fakes/clock.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { snapshotOf } from '../fakes/snapshot.ts';

const NO_RUN = refused(409, 'run.none');
const UNEXPECTED = refused(500, 'server.unexpected');
const TIMEOUT: Trouble = { status: 'failed', failure: { kind: 'timeout' } };
const UNREACHABLE: Trouble = { status: 'failed', failure: { kind: 'unreachable' } };

interface Row {
  before: RunState | null;
  action: RunAction;
  after: RunState | null;
}

function refused(httpStatus: number, code: string): Trouble {
  return { status: 'refused', refusal: { httpStatus, code, details: {} } };
}

function done(state: RunState): ApiAnswer<RunStateAnswer> {
  return { status: 'ok', value: { runId: 1, state } };
}

function reading(state: RunState | null): ApiAnswer<RunSnapshot> {
  return { status: 'ok', value: snapshotOf(state) };
}

// The work after one command: what was read before it, the command's answer, and what was read
// after it, as readings 0 and 1. `read` takes one more reading, asked for once the gap has passed.
async function commanded(
  before: ApiAnswer<RunSnapshot>,
  action: RunAction,
  given: ApiAnswer<RunStateAnswer>,
  after: ApiAnswer<RunSnapshot>,
) {
  const { doors, readings, give, answer } = heldDoors();
  const work = createWork(doors);
  work.start();
  await give(0, before);
  await pass(REREAD_GAP_MS);
  work.act(action);
  await answer(0, given);
  await give(1, after);
  expect(work.sending).toBeNull();
  const read = async (next: ApiAnswer<RunSnapshot>): Promise<void> => {
    await pass(REREAD_GAP_MS);
    work.reread();
    await give(readings.length - 1, next);
    expect(work.isReading).toBe(false);
  };
  return { work, read, give };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the note of a command whose answer failed', () => {
  test.each<Row>([
    { before: null, action: 'start', after: 'running' },
    { before: 'ended', action: 'start', after: 'paused' },
    { before: 'ended', action: 'start', after: 'stopping' },
    { before: 'running', action: 'pause', after: 'paused' },
    { before: 'paused', action: 'resume', after: 'running' },
    { before: 'running', action: 'stop', after: 'stopping' },
    { before: 'paused', action: 'stop', after: 'ended' },
  ])('is none when $action is followed by a reading of $after', async (row) => {
    const { work } = await commanded(reading(row.before), row.action, TIMEOUT, reading(row.after));

    expect(work.note).toBeNull();
  });

  test.each<Row>([
    { before: null, action: 'start', after: null },
    { before: 'ended', action: 'start', after: 'ended' },
    { before: 'running', action: 'pause', after: 'running' },
    { before: 'running', action: 'pause', after: 'stopping' },
    { before: 'running', action: 'pause', after: 'ended' },
    { before: 'paused', action: 'resume', after: 'paused' },
    { before: 'paused', action: 'resume', after: 'ended' },
    { before: 'running', action: 'stop', after: 'running' },
    { before: 'paused', action: 'stop', after: 'paused' },
  ])('stands when $action is followed by a reading of $after', async (row) => {
    const { work } = await commanded(
      reading(row.before),
      row.action,
      UNEXPECTED,
      reading(row.after),
    );

    expect(work.note).toEqual({ kind: 'trouble', action: row.action, trouble: UNEXPECTED });
  });

  test('does not come back when the run that was started has ended', async () => {
    const { work, read } = await commanded(reading(null), 'start', TIMEOUT, reading('running'));
    expect(work.note).toBeNull();

    await read(reading('ended'));
    expect(work.note).toBeNull();
    await read(UNREACHABLE);

    expect(work.snapshot).toMatchObject({ step: 'shown', stale: UNREACHABLE });
    expect(work.note).toBeNull();
  });

  test('stands until the asked state is read, and then goes for good', async () => {
    const { work, read } = await commanded(reading('running'), 'pause', TIMEOUT, UNREACHABLE);
    const note = { kind: 'trouble', action: 'pause', trouble: TIMEOUT };
    expect(work.note).toEqual(note);

    await read(reading('running'));
    expect(work.note).toEqual(note);
    await read(UNREACHABLE);
    expect(work.note).toEqual(note);
    await read(reading('paused'));
    expect(work.note).toBeNull();
    await read(reading('running'));

    expect(work.note).toBeNull();
  });

  test('does not come back with a reading that was out when the next command dropped it', async () => {
    const { work, give } = await commanded(
      reading('running'),
      'pause',
      TIMEOUT,
      reading('running'),
    );
    await pass(REREAD_GAP_MS);
    work.reread();
    expect(work.note).not.toBeNull();

    work.act('pause');
    await give(2, reading('running'));

    expect(work.isReading).toBe(false);
    expect(work.sending).toBe('pause');
    expect(work.note).toBeNull();
  });
});

describe('the note of a command that found no live run', () => {
  test.each<RunState>(['running', 'paused', 'stopping'])(
    'is none beside a reading of a %s run',
    async (state) => {
      const { work } = await commanded(reading('running'), 'pause', NO_RUN, reading(state));

      expect(work.note).toBeNull();
    },
  );

  test.each<RunState | null>(['ended', null])(
    'stands beside a reading of %s until a live run is read, and then goes for good',
    async (state) => {
      const { work, read } = await commanded(reading('running'), 'stop', NO_RUN, reading(state));
      expect(work.note).toEqual({ kind: 'no_run' });

      await read(UNREACHABLE);
      expect(work.note).toEqual({ kind: 'no_run' });
      await read(reading('running'));
      expect(work.note).toBeNull();
      await read(reading('ended'));

      expect(work.note).toBeNull();
    },
  );

  test('is not judged against a state that is out of date', async () => {
    const { work } = await commanded(reading('running'), 'pause', NO_RUN, UNREACHABLE);

    expect(work.snapshot).toMatchObject({ snapshot: snapshotOf('running'), stale: UNREACHABLE });
    expect(work.note).toEqual({ kind: 'no_run' });
  });
});

describe('the note of a command that was answered well', () => {
  test('says so while the state after it cannot be read, and goes for good', async () => {
    const { work, read } = await commanded(
      reading('running'),
      'pause',
      done('paused'),
      UNREACHABLE,
    );
    expect(work.note).toEqual({ kind: 'received' });

    await read(TIMEOUT);
    expect(work.note).toEqual({ kind: 'received' });
    await read(reading('running'));
    expect(work.note).toBeNull();
    await read(UNREACHABLE);

    expect(work.note).toBeNull();
  });

  test('is none beside a good reading, also when the state is not the asked one', async () => {
    const { work } = await commanded(
      reading('running'),
      'pause',
      done('stopping'),
      reading('stopping'),
    );

    expect(work.note).toBeNull();
  });

  test('says so when nothing was ever read', async () => {
    const { work } = await commanded(UNREACHABLE, 'start', done('running'), TIMEOUT);

    expect(work.snapshot).toEqual({ step: 'failed', trouble: TIMEOUT });
    expect(work.note).toEqual({ kind: 'received' });
  });
});
