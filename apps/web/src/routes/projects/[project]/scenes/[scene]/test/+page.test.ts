// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { fakeShell, removeFakeShell } from '../../../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../../../lib/test/languages/is-in-script.ts';
import { load } from '../+page.ts';
import { backend, refusal } from './fakes/backend.ts';
import { pass } from './fakes/clock.ts';
import { linesChanged } from './fakes/events.ts';
import { alertLines, button, press, probe, row, rows, words } from './fakes/on-screen.ts';
import { answerOf, lineOf, newSceneId, PROJECT_ID } from './fakes/scene-lines.ts';
import { opened, show, takeAway } from './fakes/scene-page.svelte.ts';

const FAILED = () => refusal(500, 'server.unexpected');

function heading(): HTMLElement | null {
  return document.querySelector('h1');
}

function shownNumbers(): (string | undefined)[] {
  const numbers = rows().map(({ dataset }) => dataset.value);
  return [numbers[0], numbers.at(-1)];
}

// Types a number into "Go to line" and presses "Show".
async function goTo(number: string): Promise<void> {
  const field = document.querySelector<HTMLInputElement>('input[type=number]');
  if (field === null) {
    throw new Error('"Go to line" is not on the page.');
  }
  field.value = number;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await press('Show');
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

test('the address of the page names the project and the scene', () => {
  const params = { project: PROJECT_ID, scene: newSceneId() };

  expect(load({ params } as Parameters<typeof load>[0])).toEqual({
    projectId: PROJECT_ID,
    sceneId: params.scene,
  });
});

describe('the lines', () => {
  test('are told as being read until they come', async () => {
    const served = backend(3);
    const answer = Promise.withResolvers<Response>();
    served.routes.lines = () => answer.promise;

    await show(served.sceneId);
    expect(words(probe('lines-status'))).toBe('Reading the lines');
    expect(words(heading())).toBe('Scene');
    expect(document.title).toBe('Scene in Mythori');
    expect(rows()).toHaveLength(0);
    answer.resolve(Response.json(answerOf(served.sceneId, served.lines)));
    await pass(0);

    expect(words(probe('lines-status'))).toBe('');
    expect(words(heading())).toBe('First morning');
    expect(rows()).toHaveLength(3);
    const back = document.querySelector('p > a');
    expect(back?.getAttribute('href')).toBe(`/projects/${PROJECT_ID}`);
    expect(words(back)).toBe('Back to the project');
  });

  test('show who speaks, the original, the translation and who changed it last', async () => {
    const served = backend(5);
    served.lines[1] = lineOf(2, {
      translation: { text: 'by hand', seq: 4, lastChangedBy: 'human' },
    });
    served.lines[2] = lineOf(3, {
      speaker: null,
      translation: { text: 'as asked', seq: 2, lastChangedBy: 'on_human_word' },
    });
    served.lines[3] = lineOf(4, { translation: null });
    served.lines[4] = lineOf(5, {
      isClosed: true,
      translation: { text: null, seq: 3, lastChangedBy: 'human' },
    });

    await show(served.sceneId);

    const paragraphs = rows().map((found) => [...found.querySelectorAll('p')].map(words));
    expect(paragraphs).toEqual([
      ['1', 'Aki', 'original 1', 'text 1', 'Changed by a model'],
      ['2', 'Aki', 'original 2', 'by hand', 'Changed by a human'],
      ['3', 'original 3', 'as asked', "Changed on a human's word"],
      ['4', 'Aki', 'original 4', 'No translation yet'],
      [
        '5',
        'Aki',
        'original 5',
        'No translation yet',
        'Changed by a human',
        'Closed for translation',
      ],
    ]);
    expect(probe('line-translation')?.lang).toBe('pt-BR');
  });

  test('that are none are told so', async () => {
    await opened(0);

    expect(words(probe('lines-status'))).toBe('This scene has no lines');
    expect(probe('pager')).toBeNull();
  });

  test('that did not come are told with the reason, and "Try again" brings them', async () => {
    const served = backend(3);
    served.routes.lines = FAILED;
    await show(served.sceneId);
    await pass(1_000);
    expect(alertLines('reading-failure')).toEqual([
      'The lines did not load',
      'The data service ran into an error',
    ]);

    served.routes.lines = served.ownLines;
    await press('Try again');

    expect(probe('reading-failure')).toBeNull();
    expect(rows()).toHaveLength(3);
    expect(document.activeElement).toBe(heading());
  });

  test('that could not be read again stay, and the page says they may be old', async () => {
    const served = await opened(3);

    served.routes.lines = FAILED;
    await served.send(linesChanged(served.sceneId));

    expect(alertLines('reading-failure')).toEqual([
      'What is shown may be out of date',
      'The data service ran into an error',
    ]);
    expect(rows()).toHaveLength(3);
  });

  test('change under the eye at an event of this scene', async () => {
    const served = await opened(3);
    const before = row(2);
    served.lines[1] = lineOf(2, {
      translation: { text: 'a new text', seq: 2, lastChangedBy: 'model' },
    });

    await served.send(linesChanged(served.sceneId));

    expect(row(2)).toBe(before);
    expect(words(probe('line-translation', row(2)))).toBe('a new text');
  });
});

describe('a scene longer than one window', () => {
  test('is walked through by "Next lines" and "Previous lines"', async () => {
    const served = await opened(450);
    expect(words(probe('shown-lines'))).toBe('Lines 1 to 200 of 450');
    expect(button('Previous lines')?.getAttribute('aria-disabled')).toBe('true');

    await press('Next lines');
    expect(shownNumbers()).toEqual(['201', '400']);
    expect(document.activeElement).toBe(row(201));
    await pass(1_000);
    await press('Next lines');

    expect(words(probe('shown-lines'))).toBe('Lines 401 to 450 of 450');
    expect(shownNumbers()).toEqual(['401', '450']);
    expect(button('Next lines')?.getAttribute('aria-disabled')).toBe('true');
    const asked = served.asked('lines').length;
    await press('Next lines');
    expect(served.asked('lines')).toHaveLength(asked);
    await pass(1_000);
    await press('Previous lines');
    expect(shownNumbers()).toEqual(['201', '400']);
    expect(served.asked('lines').at(-1)).toBe('lines?from=200&to=400');
  });

  test.each([
    { number: '399', window: ['201', '400'], focused: 399 },
    { number: '5', window: ['1', '200'], focused: 5 },
    { number: '99999', window: ['401', '450'], focused: 450 },
    { number: '0', window: ['1', '200'], focused: 1 },
  ])('goes to the line $number', async ({ number, window, focused }) => {
    await opened(450);

    await goTo(number);

    expect(shownNumbers()).toEqual(window);
    expect(document.activeElement).toBe(row(focused));
  });

  test('stays where it is when the next lines did not come, and says why', async () => {
    const served = await opened(450);

    served.routes.lines = FAILED;
    await press('Next lines');
    expect(alertLines('move-failed')).toEqual([
      'The lines did not load',
      'The data service ran into an error',
    ]);
    expect(document.querySelectorAll('[role=alert]')).toHaveLength(1);
    expect(shownNumbers()).toEqual(['1', '200']);
    expect(document.activeElement).toBe(button('Next lines'));

    served.routes.lines = served.ownLines;
    await pass(1_000);
    await press('Next lines');
    expect(probe('move-failed')).toBeNull();
    expect(shownNumbers()).toEqual(['201', '400']);
  });
});

test('a stream that broke is told, since the lines no longer change by themselves', async () => {
  const served = await opened(3);

  served.streams[0]?.end();
  await pass(0);

  expect(words(probe('stream-note'))).toBe('Progress is not updating. Reconnecting');
});

test('the page of another scene reads its own lines and leaves the stream of the first', async () => {
  const { calls, props } = await opened(3);
  const sceneId = newSceneId();

  props.data = { projectId: PROJECT_ID, sceneId };
  await pass(0);

  const [stream, nextStream] = calls.filter(({ url }) => url.endsWith('/api/events'));
  expect(stream?.signal.aborted).toBe(true);
  expect(nextStream?.signal.aborted).toBe(false);
  const lines = calls.filter(({ url }) => url.includes('/lines?')).at(-1);
  expect(lines?.url).toContain(`/scenes/${sceneId}/lines?from=0&to=200`);
});

test('a page taken away asks nothing more', async () => {
  const { calls } = await opened(3);

  await takeAway();
  await pass(0);

  expect(vi.getTimerCount()).toBe(0);
  expect(calls.find(({ url }) => url.endsWith('/api/events'))?.signal.aborted).toBe(true);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text of the lines is of its script',
  async (language) => {
    setLocale(language);
    const served = backend(0);
    const answer = Promise.withResolvers<Response>();
    served.routes.lines = () => answer.promise;
    await show(served.sceneId);
    const texts = [
      document.title,
      words(heading()),
      words(document.querySelector('p > a')),
      words(probe('lines-status')),
    ];
    answer.resolve(FAILED());
    await pass(1_000);
    texts.push(alertLines('reading-failure')[0] ?? null);
    await takeAway();
    await opened(0);
    texts.push(words(probe('lines-status')));
    await takeAway();
    const more = await opened(450);
    texts.push(words(probe('shown-lines')), words(document.querySelector('label')));
    texts.push(...[...(probe('pager')?.querySelectorAll('button') ?? [])].map(words));
    more.lines[0] = lineOf(1, {
      translation: { text: null, seq: 2, lastChangedBy: 'human' },
      isClosed: true,
    });
    more.lines[1] = lineOf(2, { translation: { text: 'a', seq: 2, lastChangedBy: 'human' } });
    more.lines[2] = lineOf(3, {
      translation: { text: 'a', seq: 2, lastChangedBy: 'on_human_word' },
    });
    await more.send(linesChanged(more.sceneId));
    texts.push(words(probe('line-untranslated')), words(probe('line-closed')));
    texts.push(...[2, 3, 4].map((number) => words(probe('line-changed-by', row(number)))));

    expect(new Set(texts).size).toBe(16);
    for (const text of texts) {
      expect(isInScript(language, text ?? '')).toBe(true);
    }
  },
);
