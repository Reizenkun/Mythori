// @vitest-environment happy-dom
import type { ModelChoice } from '@mythori/shared/types/model-choices.ts';
import type { ModelService } from '@mythori/shared/types/model-services.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { stubFetch } from '../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../lib/test/languages/is-in-script.ts';
import { ANSWER_DEADLINE_MS } from '../../../lib/tools/api/request.ts';
import { PAGE_HEAD } from '../../../lib/tools/focus/index.ts';
import Page from '../+page.svelte';
import { button, offered, press } from './fakes/controls.ts';
import { backendModel, fiveChoices } from './fakes/model-choices.ts';
import { probe, settle, wordsOf } from './fakes/on-screen.ts';
import { backendService, FIRST_ID } from './fakes/service-cards.ts';
import { pressAdd, typeInto } from './fakes/service-form.ts';

const STRONG: ModelChoice = {
  field: 'strong',
  serviceId: FIRST_ID,
  modelId: 'vendor/large',
  params: {},
};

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

// A backend that gives these services and choices.
function stubLists(services: ModelService[], choices = fiveChoices()) {
  return stubFetch(({ url }) => Response.json(isOfChoices(url) ? choices : services));
}

function isOfChoices(url: string): boolean {
  return url.endsWith('/api/model-choices');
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
  vi.useRealTimers();
  document.body.replaceChildren();
});

test('the page reads the services and the choices, and shows no part of a key', async () => {
  const calls = stubLists([backendService({ keyHint: 'wxyz' })]);
  show();
  await settle();

  expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
    'GET http://127.0.0.1:4100/api/model-services',
    'GET http://127.0.0.1:4100/api/model-choices',
  ]);
  expect(headings()).toEqual(['Settings', 'Model services', 'Models for the work']);
  expect(wordsOf(document.querySelector('article > h3'))).toBe('Main service');
  expect(wordsOf(probe('service-key'))).toBe('Key saved');
  expect(document.body.innerHTML).not.toContain('wxyz');
});

test('a chosen model has the name of a service the page has', async () => {
  const services = Promise.withResolvers<Response>();
  stubFetch(({ url }) =>
    isOfChoices(url) ? Response.json(fiveChoices(STRONG)) : services.promise,
  );
  show();
  await settle();
  const row = document.querySelector('[data-value=strong]');
  expect(row?.textContent).toContain('vendor/large');
  expect(row?.textContent).not.toContain('Main service');
  expect(button('Change')?.disabled).toBe(true);

  services.resolve(Response.json([backendService()]));
  await settle();

  expect(row?.textContent).toContain('Main service');
  expect(button('Change')?.disabled).toBe(false);
});

test('while the services are asked for, no line says there are none', async () => {
  stubFetch(({ url }) =>
    isOfChoices(url) ? Response.json(fiveChoices(STRONG)) : new Promise(() => {}),
  );
  show();
  await settle();

  const openers = document.querySelectorAll<HTMLButtonElement>('[data-probe=model-field] > button');
  expect([...openers].map(({ disabled }) => disabled)).toEqual([true, true, true, true, true]);
  expect(document.body.textContent).not.toContain('No model services yet. Add one above');
});

test('a good check of the service brings its models to the change that is open', async () => {
  let models: ReturnType<typeof backendModel>[] = [];
  const calls = stubFetch(({ method, url }) => {
    if (method === 'POST') {
      models = [backendModel({ id: 'vendor/large', name: 'Large' })];
      return Response.json(backendService({ status: 'ok' }));
    }
    if (url.endsWith('/models')) {
      return Response.json(models);
    }
    return Response.json(isOfChoices(url) ? fiveChoices(STRONG) : [backendService()]);
  });
  show();
  await settle();
  press('Change');
  await settle();
  expect(offered('Model')).toEqual(['Choose a model']);

  probe('service-check')?.click();
  await settle();

  const asked = calls.filter(({ url }) => url.endsWith(`/${FIRST_ID}/models`));
  expect(asked).toHaveLength(2);
  expect(offered('Model')).toEqual(['Choose a model', 'Large (vendor/large)']);
});

test('the window is named after the page', () => {
  document.title = 'another page';
  stubLists([]);

  show();

  expect(document.title).toBe('Mythori settings');
  expect(document.querySelectorAll('h2')).toHaveLength(2);
});

test("the page's heading can take the focus of what leaves above it", () => {
  stubLists([]);

  show();

  const heading = document.querySelector('h1');
  expect(heading?.id).toBe(PAGE_HEAD);
  expect(heading?.getAttribute('tabindex')).toBe('-1');
});

test('its own link is the current one', () => {
  stubLists([]);

  show();

  const current = document.querySelector('nav [aria-current=page]');
  expect(current?.getAttribute('href')).toBe('/settings');
});

test('a page taken away while both lists are asked for ends without a fault', async () => {
  const services = Promise.withResolvers<Response>();
  const choices = Promise.withResolvers<Response>();
  const calls = stubFetch(({ url }) => (isOfChoices(url) ? choices.promise : services.promise));
  show();
  await settle();
  expect(calls).toHaveLength(2);

  await expect(takeAway()).resolves.toBeUndefined();
  services.resolve(Response.json([backendService()]));
  choices.resolve(Response.json(fiveChoices()));
  await settle();

  expect(document.querySelector('main')).toBeNull();
  expect(calls).toHaveLength(2);
});

test('a page taken away during a check asks nothing more', async () => {
  const answer = Promise.withResolvers<Response>();
  const calls = stubFetch(({ method, url }) => {
    const list = isOfChoices(url) ? fiveChoices() : [backendService()];
    return method === 'POST' ? answer.promise : Response.json(list);
  });
  show();
  await settle();
  probe('service-check')?.click();
  await settle();
  expect(calls.map(({ method }) => method)).toEqual(['GET', 'GET', 'POST']);

  await takeAway();
  answer.resolve(Response.json({ error: { code: 'service.changed' } }, { status: 409 }));
  await settle();

  expect(calls).toHaveLength(3);
});

test('a page taken away while a choice is sent does not read the choices again', async () => {
  const answer = Promise.withResolvers<Response>();
  const calls = stubFetch(({ method, url }) => {
    const list = isOfChoices(url) ? fiveChoices(STRONG) : [backendService()];
    return method === 'PUT' ? answer.promise : Response.json(list);
  });
  show();
  await settle();
  press('Change');
  press('Clear the choice');
  await settle();
  expect(calls.at(-1)?.method).toBe('PUT');
  const count = calls.length;

  await takeAway();
  answer.reject(new TypeError('fetch failed'));
  await settle();

  expect(calls).toHaveLength(count);
});

test('a lost add and the lost list after it are told each in its own place', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let isAddSent = false;
  stubFetch(({ method, url }) => {
    if (method === 'POST') {
      isAddSent = true;
      throw new TypeError('fetch failed');
    }
    const list = isOfChoices(url) ? fiveChoices() : [backendService()];
    return isAddSent ? new Promise(() => {}) : Response.json(list);
  });
  show();
  await settle();
  typeInto('Name', 'Added');
  typeInto('Key', 'a-key');

  pressAdd();
  await settle();
  await vi.advanceTimersByTimeAsync(ANSWER_DEADLINE_MS);
  await settle();

  const linesOf = (name: string) =>
    [...document.querySelectorAll(`[data-probe=${name}] > p`)].map(wordsOf);
  expect(linesOf('add-trouble')).toEqual([
    'The service may have been added. See the list',
    'No connection to the data service',
  ]);
  expect(linesOf('services-stale')).toEqual([
    'The list may be out of date',
    'The data service did not answer in 30 seconds',
  ]);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)('in %s the headings are of its script', (language) => {
  document.title = 'another page';
  stubLists([]);
  show();

  setLocale(language);
  flushSync();

  expect(new Set(headings()).size).toBe(3);
  for (const heading of headings()) {
    expect(isInScript(language, heading ?? '')).toBe(true);
  }
  expect(isInScript(language, document.title)).toBe(true);
});
