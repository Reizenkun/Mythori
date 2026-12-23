// @vitest-environment happy-dom
import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../../lib/test/fakes/fake-shell.ts';
import { backend } from '../fakes/backend.ts';
import { probe, words } from '../fakes/on-screen.ts';
import { jobOf, progressOf } from '../fakes/scene-job.ts';
import { show, takeAway } from '../fakes/scene-page.svelte.ts';

const LEFT_OUT = 'The model did not take its reasoning setting. Requests asked without it: 3';

/** The counts on the page of a scene of 480 lines whose job stands like this. */
async function countsOf(job: SceneJob): Promise<(string | null)[]> {
  const served = backend(480);
  served.held.job = job;
  await show(served.sceneId);
  return [...(probe('translation-counts')?.children ?? [])].map(words);
}

beforeEach(() => {
  vi.useFakeTimers();
  setLocale('en');
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  document.body.replaceChildren();
  vi.useRealTimers();
});

test('a translation that is done tells how many requests went without the reasoning setting', async () => {
  const counts = { missed: 1, missedAt: [5], reasoningLeftOut: 3 };
  expect(await countsOf(jobOf('done', { progress: progressOf(480, counts) }))).toEqual([
    'Not written, the model gave no text: 1',
    'Lines not written: 5',
    LEFT_OUT,
  ]);
});

test('says nothing of the setting when every request was sent with it', async () => {
  const progress = progressOf(480, { kept: 12 });
  expect(await countsOf(jobOf('done', { progress }))).toEqual(['Kept as a human left them: 12']);
});

test.each(['failed', 'cancelled'] as const)('a %s translation tells it too', async (status) => {
  const progress = progressOf(80, { reasoningLeftOut: 3 });
  expect(await countsOf(jobOf(status, { progress }))).toEqual([
    'Translated: 80 lines written',
    LEFT_OUT,
  ]);
});
