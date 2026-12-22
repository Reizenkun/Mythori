// @vitest-environment happy-dom
import { inspect } from 'node:util';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { stubFetch } from '../../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import { ANSWER_DEADLINE_MS } from '../../../../lib/tools/api/request.ts';
import Page from '../../+page.svelte';
import KeyForm from '../../components/key-form.svelte';
import ServiceList from '../../components/service-list.svelte';
import { createServices } from '../../tools/services.svelte.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { button, press, textField, type } from '../fakes/controls.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { probe, settle, wordsOf } from '../fakes/on-screen.ts';
import { backendService, card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

const TIMEOUT = failed({ kind: 'timeout' });
const REFUSED = refused(500, 'server.unexpected');

const SECOND_ADDRESS = 'https://models.example/v1';
const TWO_CARDS = [
  card({ id: FIRST_ID, name: 'First' }),
  card({
    id: SECOND_ID,
    name: 'Second',
    kind: 'openai-compatible',
    baseUrl: SECOND_ADDRESS,
    hasKey: false,
  }),
];

let mounted: Record<string, unknown> | null = null;

// The list with two services, the first with a key and the second without, over stand-in doors.
async function showReady() {
  const held = heldDoors();
  const services = createServices(held.doors);
  mounted = mount(ServiceList, { target: document.body, props: { services } });
  services.load();
  await held.lists.give(0, ok(TWO_CARDS));
  return held;
}

// The same list with the key form of the first service open, and a key typed in it.
async function showTyped() {
  const held = await showReady();
  press('Replace key', cardAt(0));
  type('New key', 'a-key');
  return held;
}

// The same with the key sent, by a press that put the focus on its button.
async function showSending() {
  const held = await showTyped();
  pressFocused('Save and check');
  return held;
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
}

function found<T>(element: T | null | undefined, name: string): T {
  if (!element) {
    throw new Error(`the page shows no ${name}`);
  }
  return element;
}

// The card in this place, the first being 0.
function cardAt(index: number): HTMLElement {
  return found(document.querySelectorAll('article')[index], `card ${index}`);
}

function cardButtons(index: number): HTMLButtonElement[] {
  return [...cardAt(index).querySelectorAll<HTMLButtonElement>(':scope > button')];
}

function keyButton(index: number): HTMLButtonElement {
  const buttons = cardButtons(index);
  return found(
    buttons.find(({ id }) => id.endsWith('-key')),
    'key button',
  );
}

// The forms of the cards: the form of a new service is in no card.
function forms(): HTMLFormElement[] {
  return [...document.querySelectorAll<HTMLFormElement>('article > form')];
}

function openForm(): HTMLFormElement {
  return found(forms()[0], 'key form');
}

function keyField(): HTMLInputElement {
  return found(textField('New key'), 'field of the key');
}

// A press by the keyboard: the button has the focus.
function pressFocused(words: string): void {
  button(words, openForm())?.focus();
  press(words, openForm());
}

// Presses the button that opens the key form of the card, and gives it the focus.
function pressKeyButton(index: number): void {
  keyButton(index).focus();
  keyButton(index).click();
  flushSync();
}

// The elements whose words name this one, in their order.
function namedBy(element: Element): (Element | null)[] {
  const ids = element.getAttribute('aria-labelledby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id));
}

// What the first card says is under way, or found.
function region(): string | null {
  return wordsOf(cardAt(0).querySelector('[role=status]'));
}

function noteLines(): (string | null)[] {
  return [...document.querySelectorAll('[data-probe=service-note] > p')].map(wordsOf);
}

// What a screen reader and a mouse know of each button: whether it can be used.
function usability(buttons: (HTMLButtonElement | null)[]) {
  return buttons.map((one) => [one?.disabled, one?.getAttribute('aria-disabled')]);
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the key button of a card', () => {
  test('says whether a key is there to replace, and is named with its service', async () => {
    await showReady();

    const buttons = [keyButton(0), keyButton(1)];

    expect(buttons.map(wordsOf)).toEqual(['Replace key', 'Add key']);
    expect(buttons.map((one) => one.type)).toEqual(['button', 'button']);
    expect(buttons.map(namedBy)).toEqual([
      [cardAt(0).querySelector('h3'), keyButton(0)],
      [cardAt(1).querySelector('h3'), keyButton(1)],
    ]);
    expect(wordsOf(namedBy(keyButton(1))[0] ?? null)).toBe('Second');
  });

  test('opens the form, says so, and closes it by a second press', async () => {
    await showReady();
    expect(keyButton(0).getAttribute('aria-expanded')).toBe('false');
    expect(forms()).toEqual([]);

    pressKeyButton(0);
    expect(keyButton(0).getAttribute('aria-expanded')).toBe('true');
    expect(keyButton(1).getAttribute('aria-expanded')).toBe('false');
    expect(forms()).toHaveLength(1);
    pressKeyButton(0);
    await settle();

    expect(keyButton(0).getAttribute('aria-expanded')).toBe('false');
    expect(forms()).toEqual([]);
    expect(document.activeElement).toBe(keyButton(0));
  });

  test('opens nothing while the service is checked, and no button of the card is disabled', async () => {
    const { checks } = await showReady();
    expect(usability(cardButtons(0))).toEqual(Array(3).fill([false, null]));

    press('Check', cardAt(0));
    expect(usability(cardButtons(0))).toEqual(Array(3).fill([false, 'true']));
    expect(usability(cardButtons(1))).toEqual(Array(3).fill([false, null]));
    pressKeyButton(0);
    expect(forms()).toEqual([]);
    await checks.give(0, ok(card({ name: 'First', status: 'ok' })));

    expect(usability(cardButtons(0))).toEqual(Array(3).fill([false, null]));
    pressKeyButton(0);
    expect(forms()).toHaveLength(1);
  });
});

describe('the form', () => {
  test('is named by its service, and sends the key to that service', async () => {
    const { sentKeys } = await showReady();
    pressKeyButton(1);
    expect(namedBy(openForm())).toEqual([cardAt(1).querySelector('h3')]);

    type('New key', 'second-key');
    press('Save and check');

    expect(sentKeys).toEqual([
      { id: SECOND_ID, update: { apiKey: 'second-key', baseUrl: SECOND_ADDRESS } },
    ]);
  });

  test('is never sent by the browser, also while its key is out', async () => {
    const { keys } = await showTyped();
    const submits = [1, 2].map(() => new Event('submit', { bubbles: true, cancelable: true }));

    for (const submit of submits) {
      openForm().dispatchEvent(submit);
      flushSync();
    }

    expect(submits.map(({ defaultPrevented }) => defaultPrevented)).toEqual([true, true]);
    expect(keys.count).toBe(1);
  });

  test('tells a missing key under its field, sends nothing, and drops the words at the next send', async () => {
    const { keys } = await showTyped();
    type('New key', ' ');

    pressFocused('Save and check');
    await settle();
    const fault = openForm().querySelector('label + [data-probe=fault]');
    expect(fault?.getAttribute('role')).toBe('alert');
    expect(fault?.getAttribute('data-value')).toBe('key_missing');
    expect(wordsOf(fault)).toBe('Enter the key');
    expect(keys.count).toBe(0);
    expect(region()).toBe('Not checked yet');
    type('New key', 'a-key');
    press('Save and check');

    expect(keys.count).toBe(1);
    expect(probe('fault')).toBeNull();
  });

  test('stands still while the key is sent, and the card alone says so', async () => {
    const { keys } = await showTyped();
    const before = cardAt(0).querySelector('[role=status]');
    expect(keyField().readOnly).toBe(false);
    expect(usability([...openForm().querySelectorAll('button')])).toEqual([
      [false, null],
      [false, null],
    ]);

    pressFocused('Save and check');
    expect(keyField().readOnly).toBe(true);
    expect(usability([...openForm().querySelectorAll('button')])).toEqual([
      [false, 'true'],
      [false, 'true'],
    ]);
    expect(usability(cardButtons(0))).toEqual(Array(3).fill([false, 'true']));
    expect(region()).toBe('Saving the key');
    expect(cardAt(0).querySelector('[role=status]')).toBe(before);
    expect(document.activeElement).toBe(button('Save and check'));
    press('Save and check');
    press('Cancel');
    pressKeyButton(0);
    await settle();

    expect(forms()).toHaveLength(1);
    expect(keyField().value).toBe('a-key');
    expect(keys.count).toBe(1);
  });

  test('cannot be sent while the service is checked, and can be closed', async () => {
    const { keys } = await showTyped();
    press('Check', cardAt(0));
    expect(keyField().readOnly).toBe(false);
    expect(usability([button('Save and check'), button('Cancel')])).toEqual([
      [false, 'true'],
      [false, null],
    ]);

    press('Save and check');
    type('New key', ' ');
    press('Save and check');
    await settle();
    expect(keys.count).toBe(0);
    expect(probe('fault')).toBeNull();
    pressFocused('Cancel');
    await settle();

    expect(forms()).toEqual([]);
    expect(document.activeElement).toBe(keyButton(0));
  });

  test('is closed by "Cancel", which drops the key and gives the focus back', async () => {
    const { keys } = await showTyped();

    pressFocused('Cancel');
    await settle();

    expect(forms()).toEqual([]);
    expect(document.activeElement).toBe(keyButton(0));
    expect(keys.count).toBe(0);
    pressKeyButton(0);
    expect(keyField().value).toBe('');
  });

  test('goes when the key is saved, and gives the focus back while the check runs', async () => {
    const { checkedIds, keys } = await showSending();

    await keys.give(0, ok(card({ name: 'First' })));

    expect(forms()).toEqual([]);
    expect(region()).toBe('Checking the service');
    expect(checkedIds).toEqual([FIRST_ID]);
    expect(document.activeElement).toBe(keyButton(0));
    expect(keyButton(0).getAttribute('aria-expanded')).toBe('false');
  });

  test('goes when the key is saved, and leaves the focus where the user moved it', async () => {
    const { keys } = await showSending();
    const other = found(button('Check', cardAt(1)), 'check button');
    other.focus();

    await keys.give(0, ok(card({ name: 'First' })));

    expect(forms()).toEqual([]);
    expect(document.activeElement).toBe(other);
  });

  test('a first key turns the button of its card', async () => {
    const { keys } = await showReady();
    pressKeyButton(1);
    type('New key', 'a-key');
    press('Save and check');

    await keys.give(0, ok(card({ ...TWO_CARDS[1], hasKey: true })));

    expect(wordsOf(keyButton(1))).toBe('Replace key');
  });

  test.each([
    {
      end: 'a refusal',
      answer: REFUSED,
      lines: ['The key was not saved', 'The data service ran into an error'],
    },
    {
      end: 'no answer',
      answer: TIMEOUT,
      lines: [
        'The key may not have been saved. Save it again',
        'The data service did not answer in 30 seconds',
      ],
    },
  ])('keeps the key and the focus after $end, and the card says why', async (row) => {
    const { keys, lists } = await showSending();

    await keys.give(0, row.answer);
    if (row.answer === TIMEOUT) {
      await lists.give(1, ok(TWO_CARDS));
    }

    expect(noteLines()).toEqual(row.lines);
    expect(probe('fault')).toBeNull();
    expect(keyField().value).toBe('a-key');
    expect(keyField().readOnly).toBe(false);
    expect(document.activeElement).toBe(button('Save and check'));
    press('Save and check');
    expect(keys.count).toBe(2);
    expect(noteLines()).toEqual([]);
  });

  test('empties its field by itself, whoever closes it', async () => {
    const { doors, keys, lists } = heldDoors();
    const services = createServices(doors);
    services.load();
    await lists.give(0, ok([card()]));
    const onclose = vi.fn();
    const props = { services, service: card(), nameid: 'name', openerid: 'opener', onclose };
    mounted = mount(KeyForm, { target: document.body, props });
    flushSync();

    type('New key', 'a-key');
    press('Cancel');
    expect(textField('New key')?.value).toBe('');
    type('New key', 'a-key');
    press('Save and check');
    expect(textField('New key')?.value).toBe('a-key');
    await keys.give(0, ok(card()));

    expect(textField('New key')?.value).toBe('');
    expect(onclose).toHaveBeenCalledTimes(2);
  });
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every label of the key is of its script',
  async (language) => {
    await showReady();
    setLocale(language);
    flushSync();

    pressKeyButton(0);
    const label = openForm().querySelector('label')?.firstChild?.textContent?.trim();
    const buttons = [keyButton(0), keyButton(1), ...openForm().querySelectorAll('button')];
    const texts = [label, ...buttons.map(wordsOf)];

    expect(new Set(texts).size).toBe(5);
    for (const text of texts) {
      expect(isInScript(language, text ?? '')).toBe(true);
    }
  },
);

const SERVICE_URL = `http://127.0.0.1:4100/api/model-services/${FIRST_ID}`;
const KEY_END = 'Zq7x';
const KEY = `marked-${'k'.repeat(29)}${KEY_END}`;

type Reply = () => Response | Promise<Response>;

const saved: Reply = () => Response.json(backendService({ keyHint: KEY_END }));

const refusedPlainly: Reply = () =>
  Response.json({ error: { code: 'server.unexpected' } }, { status: 500 });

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

// The whole page over a backend with one service: a new key ends with the reply.
async function showPage(reply: Reply) {
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const calls = stubFetch(({ method, url }) => {
    if (method === 'PATCH') {
      return reply();
    }
    if (url.endsWith('/model-choices')) {
      return Response.json([]);
    }
    const service = backendService({ keyHint: KEY_END });
    return Response.json(method === 'GET' ? [service] : { ...service, status: 'ok' });
  });
  mounted = mount(Page, { target: document.body });
  await settle();
  pressKeyButton(0);
  return calls;
}

// Every input of the page that holds the key or its end.
function holdingInputs(): HTMLInputElement[] {
  const inputs = [...document.querySelectorAll('input')];
  return inputs.filter(({ value }) => value.includes(KEY_END));
}

function expectNoKeyInMarkup(): void {
  expect(document.documentElement.innerHTML).not.toContain(KEY);
  expect(document.documentElement.innerHTML).not.toContain(KEY_END);
}

describe('the key', () => {
  test('is hidden by its field, which asks the window to keep and check nothing', async () => {
    await showPage(saved);

    expect(keyField().type).toBe('password');
    expect(keyField().autocomplete).toBe('new-password');
    expect(keyField().getAttribute('spellcheck')).toBe('false');
    expect(keyField().hasAttribute('name')).toBe(false);
  });

  test.each([
    { name: 'a good send', reply: saved, isKept: false },
    { name: 'a refused send', reply: refusedPlainly, isKept: true },
    { name: 'a refusal that repeats the key', reply: refusedWithTheKey, isKept: true },
    { name: 'a send without an answer', reply: noAnswer, isKept: true },
  ])('is in its own field and in one request alone: $name', async ({ reply, isKept }) => {
    const said = watchConsole();
    const calls = await showPage(reply);

    type('New key', KEY);
    press('Save and check');
    expectNoKeyInMarkup();
    expect(holdingInputs()).toEqual([keyField()]);
    await settle();
    await vi.advanceTimersByTimeAsync(ANSWER_DEADLINE_MS);
    await settle();

    expect(noteLines().length > 0).toBe(isKept);
    expectNoKeyInMarkup();
    expect(holdingInputs()).toEqual(isKept ? [keyField()] : []);
    const holding = calls.filter((call) => inspect({ ...call }, { depth: 10 }).includes(KEY));
    expect(holding.map(({ method, url }) => `${method} ${url}`)).toEqual([`PATCH ${SERVICE_URL}`]);
    expect(calls.filter(({ method }) => method === 'PATCH')).toHaveLength(1);
    expect(JSON.parse(holding[0]?.body ?? '')).toStrictEqual({ apiKey: KEY, baseUrl: null });
    expect([...(holding[0]?.headers ?? [])].flat().join('\n')).not.toContain(KEY);
    expect(said.filter((part) => part.includes(KEY_END))).toEqual([]);
  });

  test('is in no input after "Cancel"', async () => {
    const calls = await showPage(saved);
    type('New key', KEY);

    press('Cancel');
    await settle();

    expect(holdingInputs()).toEqual([]);
    expectNoKeyInMarkup();
    expect(calls.filter(({ method }) => method !== 'GET')).toEqual([]);
  });
});
