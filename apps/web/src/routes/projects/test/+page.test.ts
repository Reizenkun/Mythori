// @vitest-environment happy-dom
import type { ProjectSummary } from '@mythori/shared/types/project/projects-api.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { stubFetch } from '../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../lib/test/languages/is-in-script.ts';
import Page from '../+page.svelte';

const FIRST: ProjectSummary = {
  id: '019a4d6e-2f00-7000-8000-000000000001',
  name: 'First game',
  sourceLanguage: 'ja',
  targetLanguages: ['ru'],
};
const SECOND: ProjectSummary = {
  id: '019a4d6e-2f00-7000-8000-000000000002',
  name: 'Second game',
  sourceLanguage: 'en',
  targetLanguages: ['pt-BR', 'ko'],
};

let mounted: Record<string, unknown> | null = null;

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

// The page over a backend whose answers the test gives, the first request being out.
async function opened() {
  const answers: PromiseWithResolvers<Response>[] = [];
  const calls = stubFetch(() => {
    const answer = Promise.withResolvers<Response>();
    answers.push(answer);
    return answer.promise;
  });
  mounted = mount(Page, { target: document.body });
  await settle();
  return {
    calls,
    good: async (...projects: ProjectSummary[]): Promise<void> => {
      answers.at(-1)?.resolve(Response.json({ projects }));
      await settle();
    },
    fail: async (): Promise<void> => {
      answers.at(-1)?.reject(new TypeError('fetch failed'));
      await settle();
    },
  };
}

function words(element: Element | null): string | null {
  return element?.textContent?.trim() ?? null;
}

function status(): string | null {
  return words(document.querySelector('[data-probe=projects-status]'));
}

// Every paragraph of the page outside its status.
function paragraphs(): (string | null)[] {
  return [...document.querySelectorAll('main p')].map(words);
}

function rows() {
  return [...document.querySelectorAll('[data-probe=project]')].map((row) => ({
    address: row.querySelector('a')?.getAttribute('href'),
    name: words(row.querySelector('a')),
    languages: words(row.querySelector('p')),
  }));
}

function retry(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('[data-probe=read-again]');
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

test('names the window after itself, and its own link is the current one', async () => {
  document.title = 'another page';

  await opened();

  expect(document.title).toBe('Projects in Mythori');
  expect(words(document.querySelector('h1'))).toBe('Projects');
  expect(document.querySelector('nav [aria-current=page]')?.getAttribute('href')).toBe('/projects');
});

test('asks for the projects once and says so while they are read', async () => {
  const { calls } = await opened();

  expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
    'GET http://127.0.0.1:4100/api/projects',
  ]);
  expect(status()).toBe('Reading the projects');
  expect(paragraphs()).toEqual(['Reading the projects']);
});

test('lists the projects with their languages, each a link to its scenes', async () => {
  const { good } = await opened();

  await good(FIRST, SECOND);

  expect(status()).toBe('');
  expect(rows()).toEqual([
    { address: `/projects/${FIRST.id}`, name: 'First game', languages: 'Japanese into Russian' },
    {
      address: `/projects/${SECOND.id}`,
      name: 'Second game',
      languages: 'English into Brazilian Portuguese and Korean',
    },
  ]);
});

test('without a project says how one is brought in', async () => {
  const { good } = await opened();

  await good();

  expect(paragraphs()).toEqual([
    'No projects yet',
    'A project is brought in with the import tool while Mythori is closed.',
  ]);
});

describe('a list that failed to load', () => {
  test('is told with its reason, and "Try again" brings the list', async () => {
    const { calls, good, fail } = await opened();
    await fail();
    expect(status()).toBe('');
    expect(paragraphs()).toEqual([
      'The projects did not load',
      'No connection to the data service',
    ]);

    retry()?.focus();
    retry()?.click();
    await settle();
    expect(calls).toHaveLength(2);
    expect(status()).toBe('Reading the projects');
    expect(document.activeElement).toBe(retry());
    await good(FIRST);

    expect(rows()).toHaveLength(1);
    expect(retry()).toBeNull();
    expect(document.querySelector('[role=alert]')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('h1'));
  });
});

test('a page taken away ends its request', async () => {
  const { calls } = await opened();

  await takeAway();

  expect(calls[0]?.signal.aborted).toBe(true);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every text is of its script, and the languages have their names in it',
  async (language) => {
    setLocale(language);

    const { good, fail } = await opened();
    const texts = [document.title, words(document.querySelector('h1')), status()];
    await fail();
    texts.push(paragraphs()[0] ?? null);
    retry()?.click();
    await settle();
    await good();
    texts.push(...paragraphs());
    expect(new Set(texts).size).toBe(6);
    for (const text of texts) {
      expect(isInScript(language, text ?? '')).toBe(true);
    }

    await takeAway();
    const again = await opened();
    await again.good(FIRST);
    const names = new Intl.DisplayNames(language, { type: 'language' });
    expect(rows()[0]?.languages).toContain(names.of('ja'));
    expect(rows()[0]?.languages).toContain(names.of('ru'));
  },
);
