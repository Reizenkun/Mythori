import { TRANSLATION_IN_PROGRESS } from '@mythori/shared/contract/projects-api.ts';
import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import type { RunState } from '@mythori/shared/types/runs.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { REREAD_GAP_MS } from '../../../../../../../lib/tools/events/index.ts';
import type { Trouble } from '../../../../../../../lib/types/trouble.ts';
import { createTranslation } from '../../tools/translation.svelte.ts';
import { pass } from '../fakes/clock.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { jobOf, workOf } from '../fakes/scene-job.ts';

const TIMEOUT: Trouble = { status: 'failed', failure: { kind: 'timeout' } };
const IN_PROGRESS: Trouble = {
  status: 'refused',
  refusal: { httpStatus: 409, code: TRANSLATION_IN_PROGRESS, details: {} },
};
const QUEUED = { status: 'ok', value: { jobId: 7, runState: 'running' } } as const;

function fresh() {
  const held = heldDoors();
  const translation = createTranslation(held.doors);
  // Answers the reading with this number, the first being 0.
  async function giveReading(
    index: number,
    job: SceneJob | null,
    state: RunState | null = 'running',
  ): Promise<void> {
    await held.jobs.give(index, { status: 'ok', value: { job } });
    await held.runs.give(index, { status: 'ok', value: workOf(state) });
  }
  return { ...held, translation, giveReading };
}

// The state after its first reading, with the gap over: a next ask is served at once.
async function shown(job: SceneJob | null, state: RunState | null = 'running') {
  const opened = fresh();
  void opened.translation.reread();
  await opened.giveReading(0, job, state);
  await pass(REREAD_GAP_MS);
  return opened;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a reading', () => {
  test('brings the job and the run together', async () => {
    const { translation, jobs, runs } = fresh();
    void translation.reread();
    await jobs.give(0, { status: 'ok', value: { job: jobOf('queued') } });
    expect(translation.state).toEqual({ step: 'loading' });
    expect(translation.isReading).toBe(true);

    await runs.give(0, { status: 'ok', value: workOf('paused') });

    expect(translation.state).toEqual({
      step: 'shown',
      job: jobOf('queued'),
      run: workOf('paused'),
      stale: null,
    });
    expect(translation.isReading).toBe(false);
  });

  test('that fails later keeps the last good one, and the next good one clears it', async () => {
    const { translation, jobs, runs, giveReading } = await shown(jobOf('queued'));
    const before = translation.state;

    void translation.reread();
    await jobs.give(1, { status: 'ok', value: { job: jobOf('running') } });
    await runs.give(1, TIMEOUT);
    expect(translation.state).toEqual({ ...before, stale: TIMEOUT });
    await pass(REREAD_GAP_MS);

    void translation.reread();
    await giveReading(2, jobOf('running'));
    expect(translation.state).toMatchObject({ job: jobOf('running'), stale: null });
  });
});

describe('a command', () => {
  test('is out until the state after it was read', async () => {
    const { translation, translates, giveReading } = await shown(null);

    void translation.translate('pt-BR');
    void translation.translate('pt-BR');
    void translation.startRun();
    expect(translates.calls.map(({ given }) => given)).toEqual(['pt-BR']);
    expect(translation.sending).toBe('translate');

    await translates.give(0, QUEUED);
    expect(translation.sending).toBe('translate');
    await giveReading(1, jobOf('queued'));

    expect(translation.sending).toBeNull();
    expect(translation.note).toBeNull();
    expect(translation.state).toMatchObject({ job: jobOf('queued') });
  });

  test.each(['queued', 'running'] as const)(
    'to translate is not sent for a %s job',
    async (status) => {
      const { translation, translates } = await shown(jobOf(status));

      await translation.translate('pt-BR');

      expect(translates.calls).toHaveLength(0);
      expect(translation.sending).toBeNull();
    },
  );

  test.each(['queued', 'running'] as const)(
    'to cancel is sent once for a %s job',
    async (status) => {
      const { translation, cancels, giveReading } = await shown(jobOf(status));

      void translation.cancel();
      void translation.cancel();
      expect(cancels.calls).toHaveLength(1);
      expect(translation.sending).toBe('cancel');
      await cancels.give(0, { status: 'ok', value: { job: jobOf('cancelled') } });
      await giveReading(1, jobOf('cancelled'));

      expect(cancels.calls).toHaveLength(1);
      expect(translation.sending).toBeNull();
      expect(translation.note).toBeNull();
      expect(translation.state).toMatchObject({ job: jobOf('cancelled') });
    },
  );

  test.each([null, 'done', 'failed', 'cancelled', 'superseded'] as const)(
    'to cancel is not sent when the job is over or there is none (%s)',
    async (status) => {
      const { translation, cancels } = await shown(status === null ? null : jobOf(status));

      await translation.cancel();

      expect(cancels.calls).toHaveLength(0);
      expect(translation.sending).toBeNull();
    },
  );

  test('to cancel that got no answer is told until the job is seen to be over', async () => {
    const { translation, cancels, jobs, runs, giveReading } = await shown(jobOf('running'));
    const note = { kind: 'trouble', command: 'cancel', trouble: TIMEOUT };

    void translation.cancel();
    await cancels.give(0, TIMEOUT);
    await giveReading(1, jobOf('running'));
    expect(translation.note).toEqual(note);
    await pass(REREAD_GAP_MS);

    void translation.reread();
    await jobs.give(2, { status: 'ok', value: { job: jobOf('cancelled') } });
    await runs.give(2, TIMEOUT);
    expect(translation.note).toEqual(note);
    await pass(REREAD_GAP_MS);

    void translation.reread();
    await giveReading(3, jobOf('cancelled'));
    expect(translation.note).toBeNull();
  });

  test('that got no answer says nothing when the scene is seen in the queue', async () => {
    const { translation, translates, giveReading } = await shown(null);

    void translation.translate('pt-BR');
    await translates.give(0, TIMEOUT);
    await giveReading(1, jobOf('queued'));

    expect(translation.note).toBeNull();
  });

  test('that got no answer is told while no good reading says how it ended', async () => {
    const { translation, translates, jobs, runs, giveReading } = await shown(jobOf('failed'));
    const note = { kind: 'trouble', command: 'translate', trouble: TIMEOUT };

    void translation.translate('pt-BR');
    await translates.give(0, TIMEOUT);
    await jobs.give(1, TIMEOUT);
    await runs.give(1, TIMEOUT);
    expect(translation.note).toEqual(note);
    await pass(REREAD_GAP_MS);

    void translation.reread();
    await giveReading(2, jobOf('failed'));
    expect(translation.note).toEqual(note);
    await pass(REREAD_GAP_MS);

    void translation.reread();
    await giveReading(3, jobOf('running'));
    expect(translation.note).toBeNull();
  });

  test('refused because the scene is being translated says so while it is', async () => {
    const { translation, translates, giveReading } = await shown(null);

    void translation.translate('pt-BR');
    await translates.give(0, IN_PROGRESS);
    await giveReading(1, jobOf('running'));

    expect(translation.note).toEqual({ kind: 'in_progress' });
  });

  test('refused so is told also when the state could not be read after it', async () => {
    const { translation, translates, jobs, runs } = await shown(null);

    void translation.translate('pt-BR');
    await translates.give(0, IN_PROGRESS);
    await jobs.give(1, TIMEOUT);
    await runs.give(1, TIMEOUT);

    expect(translation.note).toEqual({ kind: 'in_progress' });
    expect(translation.state).toMatchObject({ job: null, stale: TIMEOUT });
  });

  test.each([
    [null, true],
    ['ended', true],
    ['paused', false],
    ['running', false],
  ] as const)(
    'to start the work that got no answer, with the run then %s',
    async (state, isTold) => {
      const { translation, runStarts, giveReading } = await shown(jobOf('queued'), 'ended');

      void translation.startRun();
      await runStarts.give(0, TIMEOUT);
      await giveReading(1, jobOf('queued'), state);

      const note = { kind: 'trouble', command: 'start_run', trouble: TIMEOUT };
      expect(translation.note).toEqual(isTold ? note : null);
    },
  );
});

describe('stop()', () => {
  test('aborts the reading that is out and drops its answer', async () => {
    const { translation, jobs, runs, giveReading } = fresh();
    void translation.reread();

    translation.stop();
    expect([...jobs.signals, ...runs.signals].map(({ aborted }) => aborted)).toEqual([true, true]);
    await giveReading(0, jobOf('done'));

    expect(translation.state).toEqual({ step: 'loading' });
  });

  test('during a command changes nothing more and reads nothing', async () => {
    const { translation, translates, jobs } = await shown(null);
    void translation.translate('pt-BR');

    translation.stop();
    await translates.give(0, TIMEOUT);
    await pass(REREAD_GAP_MS);

    expect(jobs.calls).toHaveLength(1);
    expect(translation.note).toBeNull();
    await translation.translate('pt-BR');
    await translation.startRun();
    expect(translates.calls).toHaveLength(1);
  });
});
