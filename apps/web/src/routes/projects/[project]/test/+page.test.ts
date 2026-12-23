// @vitest-environment happy-dom
import type { DecisionsAnswer } from '@mythori/shared/types/project/decisions-api.ts';
import type {
  ProjectSummary,
  SceneRow,
  ScenesAnswer,
} from '@mythori/shared/types/project/projects-api.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { stubFetch } from '../../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import Page from '../+page.svelte';
import { load } from '../+page.ts';
import { pageProps } from './fakes/page-props.svelte.ts';

const PROJECT: ProjectSummary = {
  id: '019a4d6e-2f00-7000-8000-000000000001',
  name: 'First game',
  sourceLanguage: 'ja',
  targetLanguages: ['ru'],
};
const OTHER: ProjectSummary = {
  ...PROJECT,
  id: '019a4d6e-2f00-7000-8000-000000000002',
  name: 'Second game',
};

let mounted: Record<string, unknown> | null = null;

function sceneRow(number: number, fields: Partial<SceneRow> = {}): SceneRow {
  return {
    id: `019a4d6e-2f00-7000-9000-${String(number).padStart(12, '0')}`,
    key: `scene-${number}`,
    title: `Scene ${number}`,
    lines: 480,
    translated: 465,
    notByModel: 12,
    ...fields,
  };
}

function answerOf(project: ProjectSummary, scenes: SceneRow[]): Response {
  const answer: ScenesAnswer = { project, language: 'ru', scenes };
  return Response.json(answer);
}

/** The answer about open decisions, so many of each question, after a check unless it says none. */
function decisionsOf(
  open: number[],
  checkedVersion: number | null = 1,
  factsVersion = 1,
): Response {
  const answer: DecisionsAnswer = {
    project: PROJECT,
    factsVersion,
    checkedVersion,
    checkedAt: checkedVersion === null ? null : '2026-12-23T12:00:00.000Z',
    groups: open.map((count) => ({
      question: 'character_gender',
      language: null,
      open: count,
      lines: count,
    })),
  };
  return Response.json(answer);
}

function refusal(httpStatus: number, code: string): Response {
  return Response.json({ error: { code } }, { status: httpStatus });
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    const page = mounted;
    mounted = null;
    await unmount(page);
  }
}

// A macrotask runs after every promise reaction queued so far.
async function settle(): Promise<void> {
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  flushSync();
}

// The page over a backend whose answers the test gives, the first request for the scenes being out.
// A request for the number of decisions is answered by `decisions`, and is not among the calls.
async function opened(decisions: () => Response | Promise<Response> = () => decisionsOf([])) {
  const answers: PromiseWithResolvers<Response>[] = [];
  const calls: ReturnType<typeof stubFetch> = [];
  stubFetch((call) => {
    if (call.url.endsWith('/decisions')) {
      return decisions();
    }
    calls.push(call);
    const answer = Promise.withResolvers<Response>();
    answers.push(answer);
    return answer.promise;
  });
  const props = pageProps(PROJECT.id);
  mounted = mount(Page, { target: document.body, props });
  await settle();
  return {
    calls,
    props,
    /** Answers one request, the first being 0. */
    give: async (index: number, response: Response): Promise<void> => {
      answers[index]?.resolve(response);
      await settle();
    },
  };
}

function words(element: Element | null): string | null {
  return element?.textContent?.trim() ?? null;
}

function status(): string | null {
  return words(document.querySelector('[data-probe=scenes-status]'));
}

function alertLines(): (string | null)[] {
  return [...document.querySelectorAll('[role=alert] > p')].map(words);
}

function projectName(): string | null {
  return words(document.querySelector('[data-probe=project-name]'));
}

function rows() {
  return [...document.querySelectorAll('[data-probe=scene]')].map((row) => ({
    address: row.querySelector('a')?.getAttribute('href'),
    name: words(row.querySelector('a')),
    counts: [...row.querySelectorAll('p')].map(words),
  }));
}

function retry(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('[data-probe=read-again]');
}

async function pressRetry(): Promise<void> {
  retry()?.focus();
  retry()?.click();
  await settle();
}

beforeEach(() => {
  setLocale('en');
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  document.body.replaceChildren();
});

test('the address of the page names the project', () => {
  const event = { params: { project: PROJECT.id } } as Parameters<typeof load>[0];

  expect(load(event)).toEqual({ projectId: PROJECT.id });
});

test('names the window after itself and leads back to the projects', async () => {
  document.title = 'another page';

  await opened();

  expect(document.title).toBe('Scenes in Mythori');
  expect(words(document.querySelector('h1'))).toBe('Scenes');
  expect(words(document.querySelector('p > a[href="/projects"]'))).toBe('Back to projects');
});

test("asks for the project's scenes once and says so while they are read", async () => {
  const { calls } = await opened();

  expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
    `GET http://127.0.0.1:4100/api/projects/${PROJECT.id}/scenes`,
  ]);
  expect(status()).toBe('Reading the scenes');
});

test('lists the scenes by their titles, each a link with its lines counted', async () => {
  const { give } = await opened();
  const first = sceneRow(1);
  const second = sceneRow(2, { lines: 30, translated: 0, notByModel: 0 });

  await give(0, answerOf(PROJECT, [first, second]));

  expect(status()).toBe('');
  expect(projectName()).toBe('First game');
  expect(rows()).toEqual([
    {
      address: `/projects/${PROJECT.id}/scenes/${first.id}`,
      name: 'Scene 1',
      counts: ['465 of 480 lines translated', 'Changed by a human or on his word: 12'],
    },
    {
      address: `/projects/${PROJECT.id}/scenes/${second.id}`,
      name: 'Scene 2',
      counts: ['0 of 30 lines translated', 'Changed by a human or on his word: 0'],
    },
  ]);
});

test("leads to the project's facts", async () => {
  const { give } = await opened();

  await give(0, answerOf(PROJECT, []));

  expect(words(document.querySelector(`a[href="/projects/${PROJECT.id}/facts"]`))).toBe('Facts');
});

describe('the decisions', () => {
  const count = () => words(document.querySelector('[data-probe=decisions-open]'));
  const unchecked = () => words(document.querySelector('[data-probe=decisions-unchecked]'));

  test('are led to, with how many of them are open in all', async () => {
    const { give } = await opened(() => decisionsOf([137, 59]));

    await give(0, answerOf(PROJECT, []));

    const link = document.querySelector(`a[href="/projects/${PROJECT.id}/decisions"]`);
    expect(words(link)).toBe('Decisions');
    expect(count()).toBe('Questions without an answer: 196');
    expect(unchecked()).toBeNull();
  });

  test('of facts nobody has checked are none, and that is said', async () => {
    const { give } = await opened(() => decisionsOf([], null));

    await give(0, answerOf(PROJECT, []));

    expect(count()).toBe('Questions without an answer: 0');
    expect(unchecked()).toBe('The facts have not been checked yet');
  });

  test('of facts that changed after the check are none, and that is said', async () => {
    const { give } = await opened(() => decisionsOf([], 1, 2));

    await give(0, answerOf(PROJECT, []));

    expect(count()).toBe('Questions without an answer: 0');
    expect(unchecked()).toBe('The facts changed after the last check.');
  });

  test('whose number did not come say so beside the scenes, and it can be asked for again', async () => {
    let answer = refusal(500, 'server.unexpected');
    const gate = Promise.withResolvers<void>();
    let isHeld = false;
    const { give } = await opened(async () => {
      if (isHeld) {
        await gate.promise;
      }
      return answer;
    });
    await give(0, answerOf(PROJECT, [sceneRow(1)]));
    expect(alertLines()).toEqual([
      'The number of decisions did not load',
      'The data service ran into an error',
    ]);
    expect(rows()).toHaveLength(1);
    answer = decisionsOf([3]);
    isHeld = true;

    await pressRetry();
    expect(status()).toBe('Reading the number of decisions');
    gate.resolve();
    await settle();

    expect(count()).toBe('Questions without an answer: 3');
    expect(alertLines()).toEqual([]);
    expect(status()).toBe('');
    expect(document.activeElement).toBe(document.querySelector('h1'));
  });
});

test.each([null, '', ' '])('a scene with the title %j is named by its key', async (title) => {
  const { give } = await opened();

  await give(0, answerOf(PROJECT, [sceneRow(1, { title, key: 'chapter-1' })]));

  expect(rows()[0]?.name).toBe('chapter-1');
});

test('a list of hundreds of scenes is shown whole', async () => {
  const { give } = await opened();

  await give(
    0,
    answerOf(
      PROJECT,
      Array.from({ length: 542 }, (_, index) => sceneRow(index)),
    ),
  );

  expect(rows()).toHaveLength(542);
  expect(rows().at(-1)?.name).toBe('Scene 541');
});

test('a project without scenes says so', async () => {
  const { give } = await opened();

  await give(0, answerOf(PROJECT, []));

  expect(projectName()).toBe('First game');
  expect(words(document.querySelector('main > p:last-child'))).toBe('This project has no scenes');
});

describe('a list that did not come', () => {
  test('of a project that is not in the database says so, and can be asked for again', async () => {
    const { calls, give } = await opened();

    await give(0, refusal(404, 'project.not_found'));

    expect(alertLines()).toEqual(['This project is not in the database']);
    expect(words(retry())).toBe('Try again');
    await pressRetry();
    expect(calls).toHaveLength(2);
  });

  test('is told with its reason, and "Try again" brings the list', async () => {
    const { give } = await opened();
    await give(0, refusal(500, 'server.unexpected'));
    expect(status()).toBe('');
    expect(alertLines()).toEqual(['The scenes did not load', 'The data service ran into an error']);

    await pressRetry();
    expect(status()).toBe('Reading the scenes');
    expect(document.activeElement).toBe(retry());
    await give(1, answerOf(PROJECT, [sceneRow(1)]));

    expect(rows()).toHaveLength(1);
    expect(retry()).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('h1'));
  });
});

test('the page of another project drops the reading of the first', async () => {
  const { calls, give, props } = await opened();

  props.data = { projectId: OTHER.id };
  await settle();
  expect(calls[0]?.signal.aborted).toBe(true);
  expect(calls[1]?.url).toBe(`http://127.0.0.1:4100/api/projects/${OTHER.id}/scenes`);
  await give(1, answerOf(OTHER, [sceneRow(2)]));
  await give(0, answerOf(PROJECT, [sceneRow(1)]));

  expect(calls).toHaveLength(2);
  expect(projectName()).toBe('Second game');
  expect(rows().map(({ name }) => name)).toEqual(['Scene 2']);
});

test('a page taken away ends its request', async () => {
  const { calls } = await opened();

  await takeAway();

  expect(calls[0]?.signal.aborted).toBe(true);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text is of its script',
  async (language) => {
    setLocale(language);

    const { give } = await opened();
    const back = words(document.querySelector('p > a[href="/projects"]'));
    const texts = [document.title, words(document.querySelector('h1')), back, status()];
    await give(0, refusal(404, 'project.not_found'));
    texts.push(...alertLines());
    await pressRetry();
    await give(1, refusal(500, 'server.unexpected'));
    texts.push(alertLines()[0] ?? null);
    await pressRetry();
    await give(2, answerOf(PROJECT, []));
    texts.push(words(document.querySelector('main > p:last-child')));
    await takeAway();
    const again = await opened();
    await again.give(0, answerOf(PROJECT, [sceneRow(1)]));
    texts.push(...(rows()[0]?.counts ?? []));
    await takeAway();
    const unchecked = await opened(() => decisionsOf([1], null));
    await unchecked.give(0, answerOf(PROJECT, []));
    for (const name of ['decisions-open', 'decisions-unchecked']) {
      texts.push(words(document.querySelector(`[data-probe=${name}]`)));
    }
    texts.push(words(document.querySelector('a[href$="/decisions"]')));
    await takeAway();
    const changed = await opened(() => decisionsOf([1], 1, 2));
    await changed.give(0, answerOf(PROJECT, []));
    texts.push(words(document.querySelector('[data-probe=decisions-unchecked]')));
    await takeAway();
    const failed = await opened(() => refusal(500, 'server.unexpected'));
    await failed.give(0, answerOf(PROJECT, []));
    texts.push(alertLines()[0] ?? null);

    expect(new Set(texts).size).toBe(14);
    for (const text of texts) {
      expect(isInScript(language, text ?? '')).toBe(true);
    }
  },
);
