// @vitest-environment happy-dom
import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../../lib/test/fakes/fake-shell.ts';
import { holdOf } from '../../../../../../../lib/test/fakes/role-holds.ts';
import { isInScript } from '../../../../../../../lib/test/languages/is-in-script.ts';
import { REREAD_GAP_MS } from '../../../../../../../lib/tools/events/index.ts';
import { backend, refusal } from '../fakes/backend.ts';
import { pass } from '../fakes/clock.ts';
import { jobStarted, linesChanged } from '../fakes/events.ts';
import { alertLines, button, press, probe, row, words } from '../fakes/on-screen.ts';
import { jobOf, progressOf, workOf } from '../fakes/scene-job.ts';
import { lineOf, newSceneId, PROJECT_ID } from '../fakes/scene-lines.ts';
import { opened, show, takeAway } from '../fakes/scene-page.svelte.ts';

const RULE =
  'Lines last changed or accepted by a human are kept. Lines written by a model are replaced.';
const FAILED = () => refusal(500, 'server.unexpected');

type Served = ReturnType<typeof backend>;

function translation(): HTMLElement {
  const found = probe('translation');
  if (found === null) {
    throw new Error('The translation of the scene is not on the page.');
  }
  return found;
}

function status(): string | null {
  return words(probe('translation-status'));
}

function counts(): (string | null)[] {
  return [...(probe('translation-counts')?.children ?? [])].map(words);
}

function detail(name: string): string | null {
  return words(probe('technical-detail', probe(name) ?? document.createElement('div')));
}

// How often the page asked for the scene's job.
function readings({ calls }: Served): number {
  return calls.filter(({ method, url }) => method === 'GET' && url.endsWith('/translation')).length;
}

function posts({ calls }: Served): { url: string; body: string | null }[] {
  return calls.filter(({ method }) => method === 'POST').map(({ url, body }) => ({ url, body }));
}

function translationUrl({ sceneId }: Served): string {
  return `http://127.0.0.1:4100/api/projects/${PROJECT_ID}/scenes/${sceneId}/translation`;
}

// The page of a scene of 480 lines, whose job and run stand like this.
async function standing(job: SceneJob | null, run: RunSnapshot = workOf('running')) {
  const served = backend(480);
  served.held.job = job;
  served.held.run = run;
  await show(served.sceneId);
  await pass(REREAD_GAP_MS);
  await served.connect();
  await pass(REREAD_GAP_MS);
  return served;
}

// The backend's job or run changes, and an event of this scene tells the page.
async function change(served: Served, held: Partial<Served['held']>): Promise<void> {
  Object.assign(served.held, held);
  await served.send(jobStarted(served.sceneId));
  await pass(REREAD_GAP_MS);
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

describe('the button', () => {
  test('is "Translate scene" while no line has a text, and says what is kept', async () => {
    const served = backend(1);
    served.lines[0] = lineOf(1, { translation: null });

    await show(served.sceneId);

    expect(button('Translate scene')).not.toBeNull();
    expect(button('Translate again')).toBeNull();
    const rule = button('Translate scene')?.getAttribute('aria-describedby') ?? '';
    expect(words(document.getElementById(rule))).toBe(RULE);
  });

  test('is "Translate again" when a line has a text, or when the scene was translated', async () => {
    const served = await opened(1);
    expect(button('Translate again')).not.toBeNull();

    served.lines[0] = lineOf(1, { translation: null });
    await takeAway();
    await show(served.sceneId);
    expect(button('Translate again')).toBeNull();

    await takeAway();
    served.held.job = jobOf('done');
    await show(served.sceneId);
    expect(button('Translate again')).not.toBeNull();
    expect(words(probe('translation-kept-rule'))).toBe(RULE);
  });

  test('is not there for a scene with no lines', async () => {
    await opened(0);

    expect(words(probe('lines-status'))).toBe('This scene has no lines');
    expect(probe('translation')).toBeNull();
  });

  test('puts the scene in the queue in its language, once however often it is pressed', async () => {
    const served = await opened(3);

    await press('Translate again');
    await pass(REREAD_GAP_MS);
    await press('Translate again');

    const url = translationUrl(served);
    expect(posts(served)).toEqual([{ url, body: JSON.stringify({ language: 'pt-BR' }) }]);
    expect(status()).toBe('In the queue');
    expect(button('Translate again')?.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(button('Translate again'));
  });

  test('tells that the command is on its way', async () => {
    const served = await opened(3);
    const answer = Promise.withResolvers<Response>();
    served.routes.translate = () => answer.promise;

    await press('Translate again');

    expect(status()).toBe('Sending the command');
    expect(button('Translate again')?.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('the state of the translation', () => {
  test('goes from the queue through the lines to the counts, and the lines change', async () => {
    const served = await standing(jobOf('queued'));
    expect(status()).toBe('In the queue');

    await change(served, { job: jobOf('running') });
    expect(status()).toBe('');
    expect(words(probe('translation-progress'))).toBe('Translating: line 1 of 480');

    served.held.job = jobOf('running', { progress: progressOf(80) });
    served.lines[1] = lineOf(2, { translation: { text: 'anew', seq: 2, lastChangedBy: 'model' } });
    await served.send(linesChanged(served.sceneId));
    expect(words(probe('translation-progress'))).toBe('Translating: line 81 of 480');
    expect(words(probe('line-translation', row(2)))).toBe('anew');
    await pass(REREAD_GAP_MS);

    const progress = progressOf(480, { written: 465, kept: 12, missed: 3, missedAt: [5, 17, 81] });
    await change(served, { job: jobOf('done', { progress }) });
    expect(status()).toBe('Translated: 465 lines written');
    expect(probe('translation-progress')).toBeNull();
    expect(counts()).toEqual([
      'Kept as a human left them: 12',
      'Not written, the model gave no text: 3',
      'Lines not written: 5, 17, 81',
    ]);
    expect(button('Translate again')?.getAttribute('aria-disabled')).toBeNull();
  });

  test('never names a line past the last one', async () => {
    await standing(jobOf('running', { progress: progressOf(480) }));

    expect(words(probe('translation-progress'))).toBe('Translating: line 480 of 480');
  });

  test('tells no count of zero', async () => {
    await standing(jobOf('done', { progress: progressOf(480, { written: 1 }) }));

    expect(status()).toBe('Translated: 1 line written');
    expect(counts()).toEqual([]);
  });

  test.each([
    [{}, 'Not written, the model gave no text: 2'],
    [{ refused: 2 }, 'Not written, the model refused these lines: 2'],
    [{ cutOff: 2 }, 'Not written, the answer was cut off: 2'],
    [{ unreadable: 2 }, 'Not written, the answer could not be read: 2'],
    [{ outdated: 2 }, 'Not written, the line changed while it was being translated: 2'],
    [{ sourceLeft: 2 }, 'Not written, letters of the original were left in the text: 2'],
    [{ requestMark: 2 }, 'Not written, a mark of the request was left in the text: 2'],
  ])('names the one reason of the missed lines: %j', async (reason, said) => {
    const progress = progressOf(480, { missed: 2, ...reason, missedAt: [5, 17] });
    await standing(jobOf('done', { progress }));

    expect(counts()).toEqual([said, 'Lines not written: 5, 17']);
  });

  test('shares the missed lines out among their reasons', async () => {
    const failed = { refused: 2, cutOff: 3, unreadable: 4 };
    const left = { outdated: 5, sourceLeft: 6, requestMark: 7 };
    const reasons = { missed: 28, ...failed, ...left };
    await standing(jobOf('done', { progress: progressOf(480, { ...reasons, missedAt: [5] }) }));

    expect(counts()).toEqual([
      'Not written, the model gave no text: 1',
      'Not written, the model refused these lines: 2',
      'Not written, the answer was cut off: 3',
      'Not written, the answer could not be read: 4',
      'Not written, the line changed while it was being translated: 5',
      'Not written, letters of the original were left in the text: 6',
      'Not written, a mark of the request was left in the text: 7',
      'The first lines not written: 5',
    ]);
  });

  test('says that the numbers of missed lines are only the first', async () => {
    const missedAt = Array.from({ length: 20 }, (_, index) => index + 1);
    await standing(jobOf('done', { progress: progressOf(480, { missed: 21, missedAt }) }));

    expect(counts().at(-1)).toBe(`The first lines not written: ${missedAt.join(', ')}`);
  });

  test('tells why the translation failed, and what was written before', async () => {
    const fields = { errorClass: 'refusal', reason: 'content filter' };
    await standing(jobOf('failed', { ...fields, progress: progressOf(80) }));

    expect(status()).toBe('');
    expect(alertLines('translation-failed')).toEqual([
      'The translation failed',
      'The model refused to work with this text',
    ]);
    expect(detail('translation-failed')).toBe('refusal: content filter');
    expect(counts()).toEqual(['Translated: 80 lines written']);
    expect(button('Translate again')?.getAttribute('aria-disabled')).toBeNull();
  });

  test('tells of no failed try when a job that began is back in the queue', async () => {
    await standing(jobOf('queued', { progress: progressOf(80) }));

    expect(status()).toBe('In the queue');
    expect(probe('translation-retry')).toBeNull();
  });

  test('tells of a failed try that will be repeated, and calls it no failure', async () => {
    await standing(jobOf('queued', { errorClass: 'timeout', progress: progressOf(80) }));

    expect(status()).toBe('In the queue');
    expect(probe('translation-failed')).toBeNull();
    expect(
      [...(probe('translation-retry')?.querySelectorAll(':scope > p') ?? [])].map(words),
    ).toEqual([
      'The last try failed. The translation will be tried again.',
      'The service did not answer in time',
    ]);
    expect(detail('translation-retry')).toBe('timeout');
    expect(counts()).toEqual([]);
  });

  test.each([
    ['cancelled', 'The translation was cancelled'],
    ['superseded', 'The translation was stopped'],
  ] as const)('tells how a %s job ended', async (over, said) => {
    await standing(jobOf(over, { progress: progressOf(40) }));

    expect(status()).toBe(said);
    expect(counts()).toEqual(['Translated: 40 lines written']);
  });

  test('is not read again for a job of another scene or of another kind', async () => {
    const served = await standing(jobOf('queued'));
    const before = readings(served);

    await served.send(jobStarted(newSceneId()));
    await served.send(jobStarted(served.sceneId, 'another-kind'));
    await pass(REREAD_GAP_MS);

    expect(readings(served)).toBe(before);
  });

  test('leaves what the user types as it is', async () => {
    const served = await standing(jobOf('queued'));
    await press('Edit', row(2));
    const field = row(2).querySelector('textarea');
    if (field === null) {
      throw new Error('The line 2 is not open.');
    }
    field.value = 'typed';
    field.dispatchEvent(new Event('input', { bubbles: true }));

    await change(served, { job: jobOf('running', { progress: progressOf(40) }) });
    await change(served, { job: jobOf('done', { progress: progressOf(480) }) });

    expect(row(2).querySelector('textarea')).toBe(field);
    expect(field.value).toBe('typed');
    expect(document.activeElement).toBe(field);
  });
});

describe('the cancel of the translation', () => {
  test.each([
    [null, false],
    ['queued', true],
    ['running', true],
    ['done', false],
    ['failed', false],
    ['cancelled', false],
    ['superseded', false],
  ] as const)('is offered only while the job waits or runs (%s)', async (stands, isOffered) => {
    await standing(stands === null ? null : jobOf(stands));

    expect(button('Cancel the translation') !== null).toBe(isOffered);
  });

  test('says that it was cancelled and what was written, with the focus on those words', async () => {
    const served = await standing(jobOf('running', { progress: progressOf(120) }));

    await press('Cancel the translation');
    await pass(REREAD_GAP_MS);

    expect(posts(served)).toEqual([{ url: `${translationUrl(served)}/cancel`, body: null }]);
    expect(status()).toBe('The translation was cancelled');
    expect(counts()).toEqual(['Translated: 120 lines written']);
    expect(button('Cancel the translation')).toBeNull();
    expect(document.activeElement).toBe(probe('translation-status'));
    expect(button('Translate again')?.getAttribute('aria-disabled')).toBeNull();
  });

  test('is sent once however often it is pressed, and tells that it is on its way', async () => {
    const served = await standing(jobOf('running'));
    const answer = Promise.withResolvers<Response>();
    served.routes.cancel = () => answer.promise;

    await press('Cancel the translation');
    await press('Cancel the translation');

    expect(posts(served)).toHaveLength(1);
    expect(status()).toBe('Sending the command');
    expect(button('Cancel the translation')?.getAttribute('aria-disabled')).toBe('true');
  });

  test('that got no answer says so while the job still runs', async () => {
    const served = await standing(jobOf('running'));
    served.routes.cancel = () => Promise.reject(new TypeError('Failed to fetch'));

    await press('Cancel the translation');
    await pass(REREAD_GAP_MS);

    expect(alertLines('translation-note')).toEqual([
      'The translation may not have been cancelled',
      'No connection to the data service',
    ]);
    expect(button('Cancel the translation')?.getAttribute('aria-disabled')).toBeNull();

    await change(served, { job: jobOf('cancelled') });
    expect(probe('translation-note')).toBeNull();
  });

  test('leaves the scene free to be translated again', async () => {
    const served = await standing(jobOf('running'));
    await press('Cancel the translation');
    await pass(REREAD_GAP_MS);

    await press('Translate again');
    await pass(REREAD_GAP_MS);

    const url = translationUrl(served);
    const body = JSON.stringify({ language: 'pt-BR' });
    expect(posts(served)).toEqual([
      { url: `${url}/cancel`, body: null },
      { url, body },
    ]);
    expect(status()).toBe('In the queue');
  });
});

describe('a job in the queue that nothing takes', () => {
  test.each([
    [null, 'Work has not started'],
    ['ended', 'Work has ended'],
  ] as const)('tells of no run (%s), and the user starts one', async (state, said) => {
    const served = await standing(jobOf('queued'), workOf(state));
    expect(status()).toBe('In the queue');
    expect(words(probe('translation-run'))).toBe(said);

    await press('Start work');

    expect(posts(served)).toEqual([{ url: 'http://127.0.0.1:4100/api/run/start', body: null }]);
    expect(probe('translation-run')).toBeNull();
    expect(button('Start work')).toBeNull();
    expect(document.activeElement).toBe(probe('translation-status'));
  });

  test('tells of a paused run, and where it is resumed', async () => {
    await standing(jobOf('queued'), workOf('paused'));

    expect(words(probe('translation-run'))).toBe('Work is paused');
    const link = translation().querySelector('a');
    expect(words(link)).toBe('Open the work progress');
    expect(link?.getAttribute('href')).toBe('/work');
    expect(button('Start work')).toBeNull();
  });

  test('tells of a run that is stopping', async () => {
    await standing(jobOf('queued'), workOf('stopping'));

    expect(words(probe('translation-run'))).toBe('Work is stopping');
    expect(button('Start work')).toBeNull();
    expect(translation().querySelector('a')).toBeNull();
  });

  test('tells why the model waits, and where the user sets it right', async () => {
    const hold = holdOf('junior', 'key_unreadable', { detail: 'bad_tag' });
    await standing(jobOf('queued'), workOf('running', [holdOf('strong', 'timeout'), hold]));

    const said = [...(probe('translation-hold')?.querySelectorAll(':scope > p') ?? [])].map(words);
    expect(said.slice(0, 2)).toEqual(['Junior model', 'The saved key cannot be read']);
    expect(said[2]).toContain('Waiting since');
    expect(detail('translation-hold')).toBe('key_unreadable: bad_tag');
    expect(translation().querySelector('a')?.getAttribute('href')).toBe('/settings');
  });

  test('is told of only while the job is in the queue, and only for its own model', async () => {
    const waits = workOf('running', [holdOf('junior', 'no_model')]);
    const served = await standing(jobOf('running'), waits);
    expect(probe('translation-hold')).toBeNull();

    await change(served, {
      job: jobOf('queued'),
      run: workOf('running', [holdOf('middle', 'no_model')]),
    });
    expect(probe('translation-hold')).toBeNull();

    await change(served, { run: waits });
    expect(probe('translation-hold')?.dataset.value).toBe('no_model');
  });
});

describe('a command that did not go through', () => {
  test('because the scene is being translated already says so until that is over', async () => {
    const served = await opened(3);
    served.held.job = jobOf('running');

    await press('Translate again');
    await pass(REREAD_GAP_MS);

    expect(alertLines('translation-note')).toEqual(['This scene is already being translated']);
    expect(words(probe('translation-progress'))).toBe('Translating: line 1 of 3');

    await change(served, { job: jobOf('done', { progress: progressOf(3) }) });
    expect(probe('translation-note')).toBeNull();
    expect(status()).toBe('Translated: 3 lines written');
  });

  test('says that the translation may not have started, and it can be asked for again', async () => {
    const served = await opened(3);
    const own = served.routes.translate;
    served.routes.translate = FAILED;

    await press('Translate again');
    await pass(REREAD_GAP_MS);

    expect(alertLines('translation-note')).toEqual([
      'The translation may not have started',
      'The data service ran into an error',
    ]);
    expect(detail('translation-note')).toBe('server.unexpected');

    served.routes.translate = own;
    await press('Translate again');
    await pass(REREAD_GAP_MS);
    expect(probe('translation-note')).toBeNull();
    expect(status()).toBe('In the queue');
  });

  test('says so of the start of the work, until the work is seen to go on', async () => {
    const served = await standing(jobOf('queued'), workOf('ended'));
    served.routes.startRun = FAILED;

    await press('Start work');
    await pass(REREAD_GAP_MS);

    expect(alertLines('translation-note')).toEqual([
      'The command may not have gone through',
      'The data service ran into an error',
    ]);
    expect(button('Start work')?.getAttribute('aria-disabled')).toBeNull();

    await change(served, { run: workOf('running') });
    expect(probe('translation-note')).toBeNull();
  });
});

describe('a reading of the state', () => {
  test('is told until it comes', async () => {
    const served = backend(3);
    const answer = Promise.withResolvers<Response>();
    served.routes.run = () => answer.promise;

    await show(served.sceneId);
    expect(status()).toBe('Reading the state of the translation');
    expect(button('Translate again')).toBeNull();
    answer.resolve(Response.json(workOf('running')));
    await pass(0);

    expect(status()).toBe('');
    expect(button('Translate again')).not.toBeNull();
  });

  test.each(['translation', 'run'] as const)(
    'that fails (%s) says so, and is tried again',
    async (route) => {
      const served = backend(3);
      const own = served.routes[route];
      served.routes[route] = FAILED;

      await show(served.sceneId);
      await pass(REREAD_GAP_MS);
      expect(alertLines('reading-failure', translation())).toEqual([
        'The state of the translation did not load',
        'The data service ran into an error',
      ]);
      expect(button('Translate again')).toBeNull();

      served.routes[route] = own;
      await press('Try again', translation());
      expect(probe('reading-failure')).toBeNull();
      expect(button('Translate again')).not.toBeNull();
    },
  );

  test('that fails later leaves what is shown, and says that it may be old', async () => {
    const served = await standing(jobOf('running', { progress: progressOf(80) }));

    served.routes.translation = FAILED;
    await served.send(jobStarted(served.sceneId));

    expect(alertLines('reading-failure', translation())[0]).toBe(
      'The state of the translation may be out of date',
    );
    expect(words(probe('translation-progress'))).toBe('Translating: line 81 of 480');
  });
});

// Every text of the translation that is on the page, without the technical details.
function texts(): (string | null)[] {
  const said = translation().querySelectorAll('p:not([data-probe=technical-detail]), button, a');
  return [...said].map(words);
}

test.each(['ru', 'zh-Hans', 'ko'] as const)('the translation speaks %s', async (locale) => {
  setLocale(locale);
  const reasons = { refused: 2, cutOff: 2, unreadable: 2, outdated: 1, sourceLeft: 1 };
  const missed = { written: 458, kept: 12, missed: 10, ...reasons, requestMark: 1 };
  const some = progressOf(480, { ...missed, missedAt: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
  const first = progressOf(480, { ...missed, missedAt: [5], reasoningLeftOut: 3 });
  const waits = workOf('running', [holdOf('junior', 'no_model')]);
  const served = await standing(jobOf('failed', { errorClass: 'internal', progress: some }));
  const said = texts();

  for (const held of [
    { job: jobOf('queued', { errorClass: 'internal' }), run: workOf('ended') },
    { run: workOf('paused') },
    { run: waits },
    { job: jobOf('cancelled', { progress: first }) },
    { job: jobOf('superseded') },
    { job: jobOf('running') },
  ]) {
    await change(served, held);
    said.push(...texts());
  }
  served.routes.cancel = FAILED;
  await press(words(probe('translation-cancel')) ?? '', translation());
  await pass(REREAD_GAP_MS);
  said.push(...texts());
  await change(served, { job: jobOf('done', { progress: some }) });
  said.push(...texts());
  served.routes.translate = FAILED;
  served.routes.translation = FAILED;
  await press(words(translation().querySelector('button[aria-describedby]')) ?? '', translation());
  await pass(REREAD_GAP_MS);
  said.push(...texts());

  expect(said.length).toBeGreaterThan(30);
  for (const text of said) {
    expect(isInScript(locale, text ?? '')).toBe(true);
  }
});
