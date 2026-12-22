// @vitest-environment happy-dom
import { inspect } from 'node:util';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { stubFetch } from '../../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../../lib/test/fakes/fake-shell.ts';
import { ANSWER_DEADLINE_MS } from '../../../../lib/tools/api/request.ts';
import Page from '../../+page.svelte';
import ServiceList from '../../components/service-list.svelte';
import { windowServiceDoors } from '../../tools/service-doors.ts';
import { createServices } from '../../tools/services.svelte.ts';
import { probe, settle } from '../fakes/on-screen.ts';
import { backendService, SECOND_ID } from '../fakes/service-cards.ts';
import { field, formStatus, pressAdd, typeInto } from '../fakes/service-form.ts';

const LIST_URL = 'http://127.0.0.1:4100/api/model-services';
const KEY_END = 'Zq7x';
const KEY = `marked-${'k'.repeat(29)}${KEY_END}`;

const SAVED = backendService({ id: SECOND_ID, name: 'Added', keyHint: KEY_END });

type Reply = () => Response | Promise<Response>;

const added: Reply = () => Response.json(SAVED);

const refused: Reply = () =>
  Response.json(
    { error: { code: 'request.invalid', on: 'body', issues: [{ path: 'name', message: 'no' }] } },
    { status: 422 },
  );

const refusedWithTheKey: Reply = () =>
  Response.json(
    {
      error: {
        code: 'request.invalid',
        on: 'body',
        issues: [{ path: 'apiKey', message: `not a key: ${KEY}` }],
        given: { apiKey: KEY },
      },
    },
    { status: 422 },
  );

const noAnswer: Reply = () => new Promise(() => {});

let mounted: Record<string, unknown> | null = null;

// The backend: an add ends with the reply, a check finds a service that works, and the list read
// after the add holds the new service, with the end of its key as the backend sends it.
function backendWith(reply: Reply) {
  let isAsked = false;
  return stubFetch(({ method, url }) => {
    if (method === 'GET') {
      return Response.json(isAsked ? [SAVED] : []);
    }
    if (url === LIST_URL) {
      isAsked = true;
      return reply();
    }
    return Response.json({ ...SAVED, status: 'ok' });
  });
}

// Everything said to the console, through any of its methods, each argument as it would be read.
function watchConsole(): string[] {
  const said: string[] = [];
  const methods = Object.entries(console).filter(([, value]) => typeof value === 'function');
  for (const [name] of methods) {
    vi.spyOn(console, name as 'log').mockImplementation((...parts: unknown[]) => {
      said.push(...parts.map((part) => inspect(part, { depth: 10 })));
    });
  }
  return said;
}

const STORAGES = [localStorage, sessionStorage];
const MARKER = ['marker', 'left by the test'] as const;

// What the storage holds, each entry under its name.
function entriesOf(storage: Storage): (readonly [string, string | null])[] {
  return Array.from({ length: storage.length }, (_, index) => {
    const name = storage.key(index) ?? '';
    return [name, storage.getItem(name)] as const;
  });
}

async function sendKey(): Promise<void> {
  await settle();
  typeInto('Name', 'Added');
  typeInto('Key', KEY);
  pressAdd();
  await settle();
}

function expectNoKeyShown(): void {
  expect(document.body.innerHTML).not.toContain(KEY);
  expect(document.body.innerHTML).not.toContain(KEY_END);
  const others = [...document.querySelectorAll('input')].filter((input) => input !== field('Key'));
  expect(others).toHaveLength(1);
  for (const { value } of others) {
    expect(value).not.toContain(KEY);
  }
}

beforeEach(() => {
  setLocale('en');
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  removeFakeShell();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const storage of STORAGES) {
    storage.clear();
  }
  document.body.replaceChildren();
});

test('the watch hears every way to speak to the console', () => {
  const said = watchConsole();

  console.log('one');
  console.error(new Error('two'));
  console.debug({ a: { b: { c: { d: 'three' } } } });
  console.table(['four']);

  expect(said).toHaveLength(4);
  for (const [index, word] of ['one', 'two', 'three', 'four'].entries()) {
    expect(said[index]).toContain(word);
  }
});

describe.each([
  { name: 'a good add', reply: added, left: '', told: 'The service was added' },
  { name: 'a refused add', reply: refused, left: KEY, told: '' },
  { name: 'an add without an answer', reply: noAnswer, left: KEY, told: '' },
  { name: 'a refusal that repeats the key', reply: refusedWithTheKey, left: KEY, told: '' },
])('$name', ({ reply, left, told }) => {
  test('the key is in its own field and in one request alone', async () => {
    for (const storage of STORAGES) {
      storage.setItem(...MARKER);
    }
    const said = watchConsole();
    const calls = backendWith(reply);
    mounted = mount(Page, { target: document.body });

    await sendKey();
    expectNoKeyShown();
    await vi.advanceTimersByTimeAsync(ANSWER_DEADLINE_MS);
    await settle();

    expect(formStatus()).toBe(told);
    expect(probe('add-trouble') === null).toBe(told !== '');
    expectNoKeyShown();
    expect(field('Key').value).toBe(left);
    const holding = calls.filter(({ body }) => body?.includes(KEY));
    expect(holding.map(({ method, url }) => `${method} ${url}`)).toEqual([`POST ${LIST_URL}`]);
    for (const { url, headers } of calls) {
      expect(url).not.toContain(KEY);
      expect([...headers].flat().join('\n')).not.toContain(KEY);
    }
    expect(said.filter((part) => part.includes(KEY))).toEqual([]);
    for (const entries of STORAGES.map(entriesOf)) {
      expect(entries).toContainEqual(MARKER);
      expect(entries.flat().join('\n')).not.toContain(KEY);
    }
  });
});

test('its field hides it, and asks the window to keep and check nothing', async () => {
  backendWith(added);
  mounted = mount(Page, { target: document.body });
  await settle();

  const input = field('Key');

  expect(input.type).toBe('password');
  expect(input.autocomplete).toBe('new-password');
  expect(input.getAttribute('spellcheck')).toBe('false');
  expect(input.hasAttribute('name')).toBe(false);
});

test('the state of the page holds no part of it after a good add', async () => {
  backendWith(added);
  const services = createServices(windowServiceDoors());
  mounted = mount(ServiceList, { target: document.body, props: { services } });
  services.load();
  flushSync();

  await sendKey();

  const { list, notes, busy } = services;
  expect(list).toMatchObject({ step: 'ready', services: [{ id: SECOND_ID, hasKey: true }] });
  const held = inspect({ list, notes, busy }, { depth: 10 });
  expect(held).not.toContain(KEY);
  expect(held).not.toContain(KEY_END);
});
