import type { RunSnapshot, RunState, RunStateAnswer } from '@mythori/shared/types/runs.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { REREAD_GAP_MS } from '../../../../lib/tools/events/index.ts';
import type { ApiAnswer } from '../../../../lib/types/api.ts';
import type { Trouble } from '../../../../lib/types/trouble.ts';
import { createWork } from '../../tools/work.svelte.ts';
import { pass } from '../fakes/clock.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { snapshotOf } from '../fakes/snapshot.ts';
import { watched } from '../fakes/watched.ts';

const DONE: ApiAnswer<RunStateAnswer> = { status: 'ok', value: { runId: 1, state: 'paused' } };
const NO_RUN = refused(409, 'run.none');
const OTHER_CONFLICT = refused(409, 'run.busy');
const UNEXPECTED = refused(500, 'server.unexpected');
const NO_RUN_ELSEWHERE = refused(404, 'run.none');
const TIMEOUT: Trouble = { status: 'failed', failure: { kind: 'timeout' } };

function refused(httpStatus: number, code: string): Trouble {
  return { status: 'refused', refusal: { httpStatus, code, details: {} } };
}

function reading(state: RunState | null): ApiAnswer<RunSnapshot> {
  return { status: 'ok', value: snapshotOf(state) };
}

function fresh() {
  const held = heldDoors();
  return { ...held, work: createWork(held.doors) };
}

// The work with a run under way, its first reading ended and the gap after it passed: a next ask
// is served at once.
async function running() {
  const opened = fresh();
  opened.work.start();
  await opened.give(0, reading('running'));
  await pass(REREAD_GAP_MS);
  return opened;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('act()', () => {
  test.each([
    { name: 'a good answer', given: DONE, note: null },
    { name: 'no live run', given: NO_RUN, note: { kind: 'no_run' } },
    {
      name: 'a conflict of another kind',
      given: OTHER_CONFLICT,
      note: { kind: 'trouble', action: 'pause', trouble: OTHER_CONFLICT },
    },
    {
      name: 'that code with another status',
      given: NO_RUN_ELSEWHERE,
      note: { kind: 'trouble', action: 'pause', trouble: NO_RUN_ELSEWHERE },
    },
    {
      name: 'an unexpected error',
      given: UNEXPECTED,
      note: { kind: 'trouble', action: 'pause', trouble: UNEXPECTED },
    },
    {
      name: 'a timeout',
      given: TIMEOUT,
      note: { kind: 'trouble', action: 'pause', trouble: TIMEOUT },
    },
  ])('is out through the answer and the reading after it: $name', async ({ given, note }) => {
    const { work, commands, readings, answer, give } = await running();
    expect(work.sending).toBeNull();

    const act = watched(work.act('pause'));
    expect(commands.map((command) => command.given)).toEqual(['pause']);
    expect(work.sending).toBe('pause');
    expect(readings).toHaveLength(1);

    await answer(0, given);
    expect(readings).toHaveLength(2);
    expect(work.sending).toBe('pause');
    expect(work.note).toBeNull();
    expect(act.hasEnded).toBe(false);

    await give(1, reading('ended'));
    expect(work.sending).toBeNull();
    expect(work.note).toEqual(note);
    expect(work.snapshot).toMatchObject({ step: 'shown', snapshot: snapshotOf('ended') });
    expect(act.hasEnded).toBe(true);
  });

  test('ends only with a reading that was sent after its answer', async () => {
    const { work, readings, answer, give } = await running();
    work.reread();
    work.act('pause');
    await answer(0, DONE);
    expect(readings).toHaveLength(2);

    await give(1, reading('running'));
    expect(work.sending).toBe('pause');
    await pass(REREAD_GAP_MS);
    await give(2, reading('paused'));

    expect(work.sending).toBeNull();
    expect(work.snapshot).toMatchObject({ snapshot: snapshotOf('paused') });
  });

  test('ends also when the reading after it fails', async () => {
    const { work, answer, give } = await running();
    work.act('pause');
    await answer(0, DONE);

    await give(1, TIMEOUT);

    expect(work.sending).toBeNull();
    expect(work.note).toEqual({ kind: 'received' });
    expect(work.snapshot).toMatchObject({ step: 'shown', stale: TIMEOUT });
  });

  test('does nothing while another is out, also while the reading after that one is', async () => {
    const { work, commands, answer } = await running();
    work.act('pause');

    const second = watched(work.act('stop'));
    await answer(0, DONE);
    const third = watched(work.act('stop'));
    await pass(0);

    expect(commands).toHaveLength(1);
    expect(work.sending).toBe('pause');
    expect([second.hasEnded, third.hasEnded]).toEqual([true, true]);
  });

  test('drops what the last one left to say', async () => {
    const { work, commands, answer, give } = await running();
    work.act('pause');
    await answer(0, TIMEOUT);
    await give(1, reading('running'));
    expect(work.note).toEqual({ kind: 'trouble', action: 'pause', trouble: TIMEOUT });

    work.act('pause');

    expect(commands).toHaveLength(2);
    expect(work.note).toBeNull();
  });

  test('before start() calls nothing and resolves', async () => {
    const { work, commands, readings } = fresh();

    const act = watched(work.act('start'));
    await pass(60_000);

    expect(act.hasEnded).toBe(true);
    expect(commands).toHaveLength(0);
    expect(readings).toHaveLength(0);
    expect(work.sending).toBeNull();
  });
});

describe('after stop()', () => {
  test('the answer to a command changes nothing and asks no reading', async () => {
    const { work, readings, answer } = await running();
    const act = watched(work.act('pause'));

    work.stop();
    await answer(0, TIMEOUT);
    await pass(60_000);

    expect(work.sending).toBe('pause');
    expect(work.note).toBeNull();
    expect(readings).toHaveLength(1);
    expect(act.hasEnded).toBe(true);
  });

  test('the reading that a command waits for changes nothing', async () => {
    const { work, answer, give } = await running();
    const act = watched(work.act('pause'));
    await answer(0, TIMEOUT);

    work.stop();
    await give(1, reading('paused'));

    expect(work.sending).toBe('pause');
    expect(work.note).toBeNull();
    expect(work.snapshot).toMatchObject({ snapshot: snapshotOf('running'), stale: null });
    expect(act.hasEnded).toBe(true);
  });

  test('act() calls nothing and resolves', async () => {
    const { work, commands } = await running();
    work.stop();

    const act = watched(work.act('pause'));
    await pass(60_000);

    expect(act.hasEnded).toBe(true);
    expect(commands).toHaveLength(0);
    expect(work.sending).toBeNull();
  });
});
