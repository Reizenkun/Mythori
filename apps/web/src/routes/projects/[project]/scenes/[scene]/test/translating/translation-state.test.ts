// @vitest-environment happy-dom
import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../../lib/test/fakes/fake-shell.ts';
import { REREAD_GAP_MS } from '../../../../../../../lib/tools/events/index.ts';
import { backend } from '../fakes/backend.ts';
import { pass } from '../fakes/clock.ts';
import { button } from '../fakes/on-screen.ts';
import { jobOf } from '../fakes/scene-job.ts';
import { show, takeAway } from '../fakes/scene-page.svelte.ts';

// The page of a scene whose job stands like this, and the commands it sent so far.
async function standing(status: SceneJob['status']) {
  const served = backend(3);
  served.held.job = jobOf(status);
  await show(served.sceneId);
  await pass(REREAD_GAP_MS);
  return (): (string | undefined)[] =>
    served.calls
      .filter(({ method }) => method === 'POST')
      .map(({ url }) => url.split(served.sceneId).at(-1));
}

// A click as the window counts it: the second of a double click has the count 2 wherever it lands.
async function click(name: string, count: number): Promise<void> {
  const found = button(name);
  if (found === null) {
    throw new Error(`no button to click: ${name}`);
  }
  found.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: count }));
  await pass(0);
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

test('the second click of a double click starts no translation, and a new click does', async () => {
  const commands = await standing('cancelled');

  await click('Translate again', 2);
  expect(commands()).toEqual([]);

  await click('Translate again', 1);
  expect(commands()).toEqual(['/translation']);
});

test('the second click of a double click cancels nothing, and a new click does', async () => {
  const commands = await standing('queued');

  await click('Cancel the translation', 2);
  expect(commands()).toEqual([]);

  await click('Cancel the translation', 1);
  expect(commands()).toEqual(['/translation/cancel']);
});
