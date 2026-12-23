import type { LinesAnswer } from '@mythori/shared/types/project/projects-api.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { REREAD_GAP_MS } from '../../../../../../../lib/tools/events/index.ts';
import type { ApiAnswer } from '../../../../../../../lib/types/api.ts';
import type { ServerEvent } from '../../../../../../../lib/types/events.ts';
import type { Trouble } from '../../../../../../../lib/types/trouble.ts';
import { createDrafts } from '../../tools/drafts.svelte.ts';
import { createScene } from '../../tools/scene.svelte.ts';
import { pass } from '../fakes/clock.ts';
import { jobStarted, linesChanged } from '../fakes/events.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { workOf } from '../fakes/scene-job.ts';
import { answerOf, linesUpTo, newSceneId } from '../fakes/scene-lines.ts';

const TIMEOUT: Trouble = { status: 'failed', failure: { kind: 'timeout' } };
const FIRST = { from: 0, to: 200 };
const SECOND = { from: 200, to: 400 };

function fresh() {
  const held = heldDoors();
  const sceneId = newSceneId();
  const lines = linesUpTo(450);
  const good = (window = FIRST): ApiAnswer<LinesAnswer> => ({
    status: 'ok',
    value: answerOf(sceneId, lines, window),
  });
  return { ...held, sceneId, good, scene: createScene(sceneId, held.doors, createDrafts(sceneId)) };
}

// The scene with its first window shown, and with the gap over: a next ask is served at once.
async function shown() {
  const opened = fresh();
  opened.scene.start();
  await opened.lines.give(0, opened.good());
  await pass(REREAD_GAP_MS);
  return opened;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('start()', () => {
  test('follows the stream and reads the first window, once however often it is called', () => {
    const { scene, followed, lines } = fresh();
    expect(lines.calls).toHaveLength(0);

    scene.start();
    scene.start();

    expect(followed).toHaveLength(1);
    expect(lines.calls.map(({ given }) => given)).toEqual([FIRST]);
    expect(scene.lines).toEqual({ step: 'loading' });
    expect(scene.isReading).toBe(true);
  });
});

describe('a reading of the lines', () => {
  test('that is the first and fails leaves nothing to show, and reread() then shows', async () => {
    const { scene, lines, good } = fresh();
    scene.start();
    await lines.give(0, TIMEOUT);
    expect(scene.lines).toEqual({ step: 'failed', trouble: TIMEOUT });
    expect(scene.isReading).toBe(false);
    await pass(REREAD_GAP_MS);

    scene.reread();
    await lines.give(1, good());

    expect(scene.lines).toMatchObject({ step: 'shown', from: 0, stale: null });
  });

  test('that fails later keeps the last good one, and the next good one clears it', async () => {
    const { scene, lines, good } = await shown();
    const before = scene.lines;

    scene.reread();
    await lines.give(1, TIMEOUT);
    expect(scene.lines).toEqual({ ...before, stale: TIMEOUT });

    await pass(REREAD_GAP_MS);
    scene.reread();
    await lines.give(2, good());
    expect(scene.lines).toEqual(before);
  });

  test('is asked by an event of this scene, and not by one of another', async () => {
    const { lines, stream, sceneId } = await shown();

    stream().onEvent(linesChanged(newSceneId()));
    await pass(REREAD_GAP_MS);
    expect(lines.calls).toHaveLength(1);

    stream().onEvent(linesChanged(sceneId));
    expect(lines.calls.map(({ given }) => given)).toEqual([FIRST, FIRST]);
  });

  test('is asked by a resync', async () => {
    const { lines, stream } = await shown();

    stream().onResync('connected');

    expect(lines.calls).toHaveLength(2);
  });
});

describe('the state of the translation', () => {
  // The number of the readings of the state that this event asks for.
  async function askedBy(event: (sceneId: string) => ServerEvent): Promise<number> {
    const { jobs, runs, stream, sceneId } = await shown();
    await jobs.give(0, { status: 'ok', value: { job: null } });
    await runs.give(0, { status: 'ok', value: workOf('running') });
    expect(jobs.calls).toHaveLength(1);

    stream().onEvent(event(sceneId));
    await pass(REREAD_GAP_MS);

    expect(runs.calls).toHaveLength(jobs.calls.length);
    return jobs.calls.length - 1;
  }

  const stored = { id: 12, channel: 'work', createdAt: 1_796_185_571_949 };

  test('is read at the start and at a resync', async () => {
    const { jobs, runs, stream } = await shown();
    expect(jobs.calls).toHaveLength(1);
    await jobs.give(0, TIMEOUT);
    await runs.give(0, TIMEOUT);

    stream().onResync('connected');

    expect(jobs.calls).toHaveLength(2);
  });

  test.each<[string, (sceneId: string) => ServerEvent]>([
    ['its lines changed', linesChanged],
    ['its job began', jobStarted],
    [
      'its job failed',
      (scope) => ({
        ...stored,
        type: 'job.failed',
        payload: { id: 7, kind: 'translate-scene', scope, code: 'timeout', isFinal: false },
      }),
    ],
    [
      'the run changed',
      () => ({ ...stored, type: 'run.state', payload: { runId: 1, state: 'paused' } }),
    ],
    [
      'its model waits',
      () => ({ ...stored, type: 'role.hold', payload: { field: 'junior', reason: 'timeout' } }),
    ],
    [
      'its model waits no more',
      () => ({ ...stored, type: 'role.released', payload: { field: 'junior' } }),
    ],
  ])('is read again when %s', async (_, event) => {
    expect(await askedBy(event)).toBe(1);
  });

  test.each<[string, (sceneId: string) => ServerEvent]>([
    ['the lines of another scene changed', () => linesChanged(newSceneId())],
    ['the job of another scene began', () => jobStarted(newSceneId())],
    ['a job of another kind began', (scope) => jobStarted(scope, 'another-kind')],
    [
      'another model waits',
      () => ({ ...stored, type: 'role.hold', payload: { field: 'strong', reason: 'timeout' } }),
    ],
  ])('is not read again when %s', async (_, event) => {
    expect(await askedBy(event)).toBe(0);
  });

  test('is read no more after stop()', async () => {
    const { scene, jobs, stream, sceneId } = await shown();

    scene.stop();
    stream().onEvent(jobStarted(sceneId));
    await scene.translation.reread();

    expect(jobs.calls).toHaveLength(1);
    expect(jobs.signals[0]?.aborted).toBe(true);
  });
});

describe('show()', () => {
  test('brings the window that holds the line, and the old one stays until then', async () => {
    const { scene, lines, good } = await shown();

    const move = scene.show(398);
    expect(scene.isMoving).toBe(true);
    expect(scene.lines).toMatchObject({ step: 'shown', from: 0 });
    expect(lines.calls[1]?.given).toEqual(SECOND);
    await lines.give(1, good(SECOND));

    expect(await move).toBeNull();
    expect(scene.isMoving).toBe(false);
    expect(scene.lines).toMatchObject({ step: 'shown', from: 200 });
  });

  test('of a line that is on the page asks nothing', async () => {
    const { scene, lines } = await shown();

    expect(await scene.show(199)).toBeNull();

    expect(lines.calls).toHaveLength(1);
    expect(scene.isMoving).toBe(false);
  });

  test('that fails gives its trouble, and the page goes on with the window it had', async () => {
    const { scene, lines, good, stream, sceneId } = await shown();
    const before = scene.lines;

    const move = scene.show(200);
    await lines.give(1, TIMEOUT);

    expect(await move).toEqual(TIMEOUT);
    expect(scene.isMoving).toBe(false);
    expect(scene.lines).toEqual(before);
    await pass(REREAD_GAP_MS);
    stream().onEvent(linesChanged(sceneId));
    expect(lines.calls[2]?.given).toEqual(FIRST);
    await lines.give(2, good());
    expect(scene.lines).toEqual(before);
  });

  test('is served after a reading of the old window that is still out', async () => {
    const { scene, lines, good } = await shown();
    scene.reread();
    const move = scene.show(200);
    expect(lines.calls).toHaveLength(2);

    await lines.give(1, good());
    expect(scene.isMoving).toBe(true);
    await pass(REREAD_GAP_MS);
    expect(lines.calls[2]?.given).toEqual(SECOND);
    await lines.give(2, good(SECOND));

    expect(await move).toBeNull();
    expect(scene.lines).toMatchObject({ step: 'shown', from: 200 });
  });

  test('while an event comes reads the new window once more', async () => {
    const { scene, lines, good, stream, sceneId } = await shown();
    scene.show(200);

    stream().onEvent(linesChanged(sceneId));
    await lines.give(1, good(SECOND));
    await pass(REREAD_GAP_MS);

    expect(lines.calls.map(({ given }) => given)).toEqual([FIRST, SECOND, SECOND]);
  });
});

test('stop() ends the reading and the stream, and nothing is asked after it', async () => {
  const { scene, lines, good, stop, stream, sceneId } = await shown();
  const move = scene.show(200);
  const before = scene.lines;

  scene.stop();
  expect(await move).toBeNull();
  await lines.give(1, good(SECOND));
  stream().onEvent(linesChanged(sceneId));
  scene.reread();
  await pass(60_000);

  expect(lines.signals[1]?.aborted).toBe(true);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(lines.calls).toHaveLength(2);
  expect(scene.lines).toBe(before);
  expect(scene.stream).toEqual({ status: 'connecting' });
});
