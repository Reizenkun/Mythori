// @vitest-environment happy-dom
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { stubFetch } from '../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../lib/test/languages/is-in-script.ts';
import { PAGE_HEAD } from '../../lib/tools/focus/index.ts';
import FirstRun from '../components/first-run.svelte';
import { OPENING_LIMIT_MS, OPENING_STEP_MS } from '../tools/setup.svelte.ts';

const SUGGESTED = 'C:\\Mythori\\data';
const NEEDED = { state: 'needed', suggested: SUGGESTED, earlier: null };
const OPENING = { state: 'opening', folder: SUGGESTED };
const READY = { state: 'ready', folder: SUGGESTED };
const TOO_LONG = { error: { code: 'location.too_long', limit: 180 } };
const NOT_WRITABLE = { error: { code: 'location.not_writable', cause: 'EPERM' } };
const NOT_ASKED = { error: { code: 'location.not_asked' } };

// The page that comes after the screen, with a heading that can take the focus.
const PAGE_WITH_HEADING = `<main><h1 id="${PAGE_HEAD}" tabindex="-1">the page</h1></main>`;

// What a button says of itself. A busy one is not disabled: that would lose the keyboard's focus.
const BUSY = { disabled: false, ariaDisabled: 'true' };
const NOT_BUSY = { disabled: false, ariaDisabled: null };

type Reply = () => Response | Promise<Response>;

let mounted: Record<string, unknown> | null = null;

function show(page = '<main>the page</main>'): void {
  const children = createRawSnippet(() => ({ render: () => page }));
  mounted = mount(FirstRun, { target: document.body, props: { children } });
  flushSync();
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
}

function json(status: number, body: unknown): Reply {
  return () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
}

function noReply(): Promise<Response> {
  return new Promise(() => {});
}

function noConnection(): Promise<Response> {
  return Promise.reject(new TypeError('fetch failed'));
}

// A reply that is held until the test gives it.
function heldReply() {
  const held = Promise.withResolvers<Response>();
  return {
    reply: () => held.promise,
    give: (reply: Reply): void => {
      held.resolve(reply());
    },
  };
}

// The desktop program with a backend that gives these replies one by one, the last one again and
// again.
function inProgram(...replies: [Reply, ...Reply[]]) {
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
  const left = [...replies];
  let reply = replies[0];
  return stubFetch(() => {
    reply = left.shift() ?? reply;
    return reply();
  });
}

// A macrotask runs after every promise reaction queued so far.
async function settle(): Promise<void> {
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  flushSync();
}

function probe(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-probe=${name}]`);
}

function text(name: string): string | null {
  return probe(name)?.textContent?.trim() ?? null;
}

// A screen reader tells only what changes inside a region that was already there.
function isStatusTold(): boolean {
  const region = probe('setup-status')?.closest('[role="status"]') ?? null;
  return region !== null;
}

function shownStep(): string | null {
  return probe('setup')?.dataset.step ?? null;
}

function hasPage(): boolean {
  return document.querySelector('main') !== null;
}

function field(): HTMLInputElement {
  const found = document.querySelector('input');
  if (found === null) {
    throw new Error('no field on the page');
  }
  return found;
}

function button(): HTMLButtonElement {
  const found = document.querySelector('button');
  if (found === null) {
    throw new Error('no button on the page');
  }
  return found;
}

function type(folder: string): void {
  field().value = folder;
  field().dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

async function press(): Promise<void> {
  button().click();
  await settle();
}

function buttonState() {
  const { disabled } = button();
  return { disabled, ariaDisabled: button().getAttribute('aria-disabled') };
}

// The only heading: the screen's own, or the one of the page that came after it.
function heading(): HTMLElement {
  const [found, ...others] = document.querySelectorAll('h1');
  if (found === undefined || others.length > 0) {
    throw new Error('not one heading on the page');
  }
  return found;
}

// What has the keyboard's focus, null when nothing has it.
function focused(): Element | null {
  return document.activeElement === document.body ? null : document.activeElement;
}

function expectFocusOnHeading(words: string): void {
  expect(heading().textContent).toBe(words);
  // A window focuses a heading only with this; happy-dom focuses any element.
  expect(heading().getAttribute('tabindex')).toBe('-1');
  expect(focused()).toBe(heading());
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  vi.useRealTimers();
  document.body.replaceChildren();
});

test('without the desktop program the page is shown at once, and nothing is asked', async () => {
  const calls = stubFetch(json(200, NEEDED));

  show();
  expect(hasPage()).toBe(true);
  await settle();

  expect(hasPage()).toBe(true);
  expect(probe('setup')).toBeNull();
  expect(calls).toEqual([]);
});

describe('in the desktop program', () => {
  test('a folder that is needed is asked for, and the page is not shown', async () => {
    inProgram(json(200, NEEDED));
    show();
    expect(shownStep()).toBe('loading');
    expect(text('setup-status')).toBe('Checking the data folder');
    expect(isStatusTold()).toBe(true);

    await settle();

    expect(shownStep()).toBe('asking');
    expect(field().value).toBe(SUGGESTED);
    expect(probe('setup-note')).toBeNull();
    expect(hasPage()).toBe(false);
  });

  test('the form posts the typed folder, and nothing can be changed or sent meanwhile', async () => {
    const calls = inProgram(json(200, NEEDED), noReply);
    show();
    await settle();

    type('D:\\mine');
    const submitted = new Event('submit', { bubbles: true, cancelable: true });
    document.querySelector('form')?.dispatchEvent(submitted);
    await settle();

    // A form the browser sends itself would load the page anew.
    expect(submitted.defaultPrevented).toBe(true);
    expect(calls.map(({ method, body }) => ({ method, body }))).toEqual([
      { method: 'GET', body: null },
      { method: 'POST', body: '{"folder":"D:\\\\mine"}' },
    ]);
    // Not disabled: a field or a pressed button that becomes disabled loses the keyboard's focus.
    expect(field().readOnly).toBe(true);
    expect(field().disabled).toBe(false);
    expect(buttonState()).toEqual(BUSY);
    expect(text('setup-status')).toBe('Checking this folder');
  });

  test('a folder is checked in words, and the refusal of the one before is gone', async () => {
    inProgram(json(200, NEEDED), json(422, NOT_WRITABLE), noReply);
    show();
    await settle();
    type('D:\\one');
    await press();
    expect(text('setup-note')).toBe('Mythori cannot write to this folder');
    expect(text('setup-detail')).toBe('EPERM');
    expect(field().readOnly).toBe(false);
    const region = document.querySelector('[role="status"]');

    type('D:\\two');
    await press();

    expect(region?.isConnected).toBe(true);
    expect(region?.textContent?.trim()).toBe('Checking this folder');
    expect(probe('setup-note')).toBeNull();
    expect(probe('setup-detail')).toBeNull();
    expect(field().value).toBe('D:\\two');
  });

  test('a choice that was not taken stays under its note, and a press sends it again', async () => {
    const calls = inProgram(json(200, NEEDED), json(409, NOT_ASKED), json(200, NEEDED), noReply);
    show();
    await settle();
    type('D:\\mine');
    await press();
    await settle();
    expect(field().value).toBe('D:\\mine');
    expect(text('setup-note')).toBe('This folder was not checked, try again');
    expect(button().disabled).toBe(false);

    await press();

    expect(calls).toHaveLength(4);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: '{"folder":"D:\\\\mine"}' });
  });

  test('a choice that got no answer stays in the field, and a press sends it again', async () => {
    const calls = inProgram(json(200, NEEDED), noConnection, noReply);
    show();
    await settle();
    type('D:\\mine');
    await press();
    expect(shownStep()).toBe('asking');
    expect(field().value).toBe('D:\\mine');
    expect(text('setup-note')).toBe('No connection to the data service');

    await press();

    expect(calls).toHaveLength(3);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: '{"folder":"D:\\\\mine"}' });
  });

  test('a refused folder stays in the field, under a note with the limit, and the button keeps the focus', async () => {
    inProgram(json(200, NEEDED), json(422, TOO_LONG));
    show();
    await settle();

    type('D:\\a very long path');
    const pressed = button();
    pressed.focus();
    await press();

    expect(probe('setup-note')?.getAttribute('role')).toBe('alert');
    expect(text('setup-note')).toContain('180');
    expect(probe('setup-detail')).toBeNull();
    expect(field().value).toBe('D:\\a very long path');
    expect(field().disabled).toBe(false);
    expect(focused()).toBe(pressed);
    expect(buttonState()).toEqual(NOT_BUSY);
  });

  test('without a folder in the field the button does not work', async () => {
    inProgram(json(200, NEEDED));
    show();
    await settle();
    expect(button().disabled).toBe(false);

    type('');
    expect(button().disabled).toBe(true);
    type(' \t');
    expect(button().disabled).toBe(true);

    type('D:\\mine');
    expect(button().disabled).toBe(false);
  });

  test('a folder that is open shows the page alone', async () => {
    inProgram(json(200, READY));
    show();
    expect(hasPage()).toBe(false);

    await settle();

    expect(hasPage()).toBe(true);
    expect(probe('setup')).toBeNull();
  });

  test('a request that failed is named, and a press asks again', async () => {
    const calls = inProgram(noConnection, json(200, READY));
    show();
    await settle();
    expect(shownStep()).toBe('stuck');
    expect(text('setup-note')).toBe('No connection to the data service');
    expect(hasPage()).toBe(false);

    await press();

    expect(calls.map(({ method }) => method)).toEqual(['GET', 'GET']);
    expect(hasPage()).toBe(true);
  });

  test('a folder that did not open is asked for again, with the reason beside the note', async () => {
    inProgram(json(200, { state: 'failed', folder: 'D:\\mine', reason: 'the disk is full' }));
    show();
    await settle();

    expect(text('setup-note')).toBe('The data in this folder did not open');
    expect(document.querySelector('dt')?.textContent).toBe('Technical details');
    expect(text('setup-detail')).toBe('the disk is full');
    expect(probe('setup-detail')?.lang).toBe('en');
    expect(field().value).toBe('D:\\mine');
  });

  test('a folder beside the note is not marked as English', async () => {
    const earlier = { problem: 'folder_missing', folder: 'D:\\папка' };
    inProgram(json(200, { ...NEEDED, earlier }));
    show();
    await settle();

    expect(text('setup-detail')).toBe('D:\\папка');
    expect(probe('setup-detail')?.lang).toBe('');
  });

  test('another language changes the texts already shown', async () => {
    inProgram(json(200, { state: 'failed', folder: 'D:\\mine', reason: 'the disk is full' }));
    show();
    await settle();
    const label = (): string => document.querySelector('label')?.firstChild?.textContent ?? '';
    expect(label().trim()).toBe('Folder for your data');

    setLocale('ru');
    flushSync();

    for (const words of [label(), text('setup-note'), button().textContent]) {
      expect(isInScript('ru', words ?? '')).toBe(true);
    }
    expect(text('setup-detail')).toBe('the disk is full');
  });
});

describe('while the folder opens', () => {
  test('nothing is asked once the screen is taken away', async () => {
    vi.useFakeTimers();
    const calls = inProgram(json(200, OPENING));
    show();
    await vi.advanceTimersByTimeAsync(OPENING_STEP_MS);
    expect(shownStep()).toBe('opening');
    expect(text('setup-status')).toBe('Opening the data folder');
    expect(isStatusTold()).toBe(true);
    expect(text('setup-path')).toBe(SUGGESTED);
    expect(calls).toHaveLength(2);

    await takeAway();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(calls).toHaveLength(2);
  });

  test('an opening past the limit is called slow, and a press asks again, with the focus on the heading', async () => {
    vi.useFakeTimers();
    const calls = inProgram(json(200, OPENING));
    show();
    await vi.advanceTimersByTimeAsync(OPENING_LIMIT_MS + OPENING_STEP_MS);
    expect(shownStep()).toBe('slow');
    expect(text('setup-status')).toBe('Opening takes longer than usual');
    expect(isStatusTold()).toBe(true);
    expect(text('setup-path')).toBe(SUGGESTED);
    const askedAtLimit = calls.length;

    button().focus();
    button().click();
    await vi.advanceTimersByTimeAsync(0);

    expect(calls).toHaveLength(askedAtLimit + 1);
    expect(shownStep()).toBe('opening');
    expectFocusOnHeading('Data folder');
  });
});

describe('the keyboard focus', () => {
  test('the heading names the screen on every step and can take the focus', async () => {
    inProgram(json(200, NEEDED));
    show(PAGE_WITH_HEADING);
    expect(shownStep()).toBe('loading');
    const atFirst = heading();
    expect(atFirst.textContent).toBe('Data folder');
    expect(atFirst.getAttribute('tabindex')).toBe('-1');
    expect(focused()).toBeNull();

    await settle();

    expect(shownStep()).toBe('asking');
    expect(heading()).toBe(atFirst);
    expect(atFirst.textContent).toBe('Data folder');
    expect(focused()).toBeNull();
  });

  test('a pressed "Use this folder" keeps the focus while the folder is checked, the heading takes it when the form leaves, and the page\'s heading when the screen leaves', async () => {
    vi.useFakeTimers();
    const choice = heldReply();
    const calls = inProgram(json(200, NEEDED), choice.reply, json(200, OPENING), json(200, READY));
    show(PAGE_WITH_HEADING);
    await vi.advanceTimersByTimeAsync(0);

    const pressed = button();
    pressed.focus();
    pressed.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(focused()).toBe(pressed);
    expect(buttonState()).toEqual(BUSY);

    pressed.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
    expect(focused()).toBe(pressed);

    choice.give(json(200, OPENING));
    await vi.advanceTimersByTimeAsync(0);
    expect(shownStep()).toBe('opening');
    expectFocusOnHeading('Data folder');

    await vi.advanceTimersByTimeAsync(OPENING_STEP_MS);
    expectFocusOnHeading('Data folder');
    await vi.advanceTimersByTimeAsync(OPENING_STEP_MS);
    expect(probe('setup')).toBeNull();
    expectFocusOnHeading('the page');
  });

  test("the field's focus goes to the heading when the form leaves", async () => {
    vi.useFakeTimers();
    inProgram(json(200, NEEDED), json(200, OPENING));
    show(PAGE_WITH_HEADING);
    await vi.advanceTimersByTimeAsync(0);

    field().focus();
    const submitted = new Event('submit', { bubbles: true, cancelable: true });
    document.querySelector('form')?.dispatchEvent(submitted);
    await vi.advanceTimersByTimeAsync(0);

    expect(shownStep()).toBe('opening');
    expectFocusOnHeading('Data folder');
  });

  test("a choice that was not taken while the folder is open already: the page's heading", async () => {
    inProgram(json(200, NEEDED), json(409, NOT_ASKED), json(200, READY));
    show(PAGE_WITH_HEADING);
    await settle();

    button().focus();
    await press();
    await settle();

    expect(probe('setup')).toBeNull();
    expectFocusOnHeading('the page');
  });

  test('a page that has no such heading: the focus is on nothing', async () => {
    // The page the window opens at is such a page today: the focus is lost there.
    inProgram(json(200, NEEDED), json(409, NOT_ASKED), json(200, READY));
    show();
    await settle();

    button().focus();
    await press();
    await settle();

    expect(hasPage()).toBe(true);
    expect(focused()).toBeNull();
  });

  test('"Try again" hands its focus to the heading', async () => {
    const read = heldReply();
    inProgram(noConnection, read.reply);
    show(PAGE_WITH_HEADING);
    await settle();
    expect(shownStep()).toBe('stuck');

    button().focus();
    await press();
    expect(shownStep()).toBe('loading');
    expectFocusOnHeading('Data folder');

    read.give(json(200, READY));
    await settle();
    expectFocusOnHeading('the page');
  });

  test('a press made with the focus on nothing leaves it on nothing', async () => {
    vi.useFakeTimers();
    inProgram(json(200, NEEDED), json(200, OPENING), json(200, READY));
    show(PAGE_WITH_HEADING);
    await vi.advanceTimersByTimeAsync(0);

    button().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(shownStep()).toBe('opening');
    expect(focused()).toBeNull();

    await vi.advanceTimersByTimeAsync(OPENING_STEP_MS);
    expect(heading().textContent).toBe('the page');
    expect(focused()).toBeNull();
  });

  test('a folder open from the start: nothing takes the focus', async () => {
    inProgram(json(200, READY));
    show(PAGE_WITH_HEADING);
    expect(focused()).toBeNull();

    await settle();

    expect(heading().textContent).toBe('the page');
    expect(focused()).toBeNull();
  });
});
