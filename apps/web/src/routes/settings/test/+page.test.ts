// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { stubFetch } from '../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../lib/test/languages/is-in-script.ts';
import Page from '../+page.svelte';
import { probe, settle, wordsOf } from './fakes/on-screen.ts';
import { backendService } from './fakes/service-cards.ts';

let mounted: Record<string, unknown> | null = null;

function show(): void {
  mounted = mount(Page, { target: document.body });
  flushSync();
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    const page = mounted;
    mounted = null;
    await unmount(page);
  }
}

function headings(): (string | null)[] {
  return [...document.querySelectorAll('h1, h2')].map(wordsOf);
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

test('the page reads the services and shows no part of a key', async () => {
  const calls = stubFetch(() => Response.json([backendService({ keyHint: 'wxyz' })]));
  show();
  await settle();

  expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
    'GET http://127.0.0.1:4100/api/model-services',
  ]);
  expect(headings()).toEqual(['Settings', 'Model services']);
  expect(wordsOf(document.querySelector('article > h3'))).toBe('Main service');
  expect(wordsOf(probe('service-key'))).toBe('Key saved');
  expect(document.body.innerHTML).not.toContain('wxyz');
});

test('the window is named after the page', () => {
  document.title = 'another page';
  stubFetch(() => Response.json([]));

  show();

  expect(document.title).toBe('Mythori settings');
  expect(document.querySelectorAll('h2')).toHaveLength(1);
});

test('its own link is the current one', () => {
  stubFetch(() => Response.json([]));

  show();

  const current = document.querySelector('nav [aria-current=page]');
  expect(current?.getAttribute('href')).toBe('/settings');
});

test('a page taken away while the services are asked for ends without a fault', async () => {
  const answer = Promise.withResolvers<Response>();
  const calls = stubFetch(() => answer.promise);
  show();
  await settle();
  expect(calls).toHaveLength(1);

  await expect(takeAway()).resolves.toBeUndefined();
  answer.resolve(Response.json([backendService()]));
  await settle();

  expect(document.querySelector('main')).toBeNull();
  expect(calls).toHaveLength(1);
});

test('a page taken away during a check asks nothing more', async () => {
  const answer = Promise.withResolvers<Response>();
  const calls = stubFetch(({ method }) =>
    method === 'POST' ? answer.promise : Response.json([backendService()]),
  );
  show();
  await settle();
  probe('service-check')?.click();
  await settle();
  expect(calls.map(({ method }) => method)).toEqual(['GET', 'POST']);

  await takeAway();
  answer.resolve(Response.json({ error: { code: 'service.changed' } }, { status: 409 }));
  await settle();

  expect(calls).toHaveLength(2);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)('in %s the headings are of its script', (language) => {
  document.title = 'another page';
  stubFetch(() => Response.json([]));
  show();

  setLocale(language);
  flushSync();

  const [title, section] = headings();
  expect(title).not.toBe(section);
  expect(isInScript(language, title ?? '')).toBe(true);
  expect(isInScript(language, section ?? '')).toBe(true);
  expect(isInScript(language, document.title)).toBe(true);
});
