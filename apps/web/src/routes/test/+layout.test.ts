// @vitest-environment happy-dom
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { getLocale, setLocale } from 'yapyak';
import { stubFetch } from '../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../lib/test/languages/is-in-script.ts';
import { PAGE_HEAD } from '../../lib/tools/focus/index.ts';
import type { BackendPhase, BackendState, ShellFailure } from '../../lib/types/shell.ts';
import Layout from '../+layout.svelte';

const ENDED: ShellFailure = { code: 'ended', detail: 'exit code 1' };
const ADDRESS = { port: 4100, token: '0123456789abcdef'.repeat(4) };

const READY: LocationAnswer = { state: 'ready', folder: 'C:\\data' };
const NEEDED: LocationAnswer = { state: 'needed', suggested: 'C:\\data', earlier: null };

// A page with a heading that can take the focus, and a control of its own.
const PAGE_WITH_HEADING = `<main><h1 id="${PAGE_HEAD}" tabindex="-1">the page</h1><button type="button" id="in-page">In</button></main>`;

// What a button says of itself. A busy one is not disabled: that would lose the keyboard's focus.
const BUSY = { disabled: false, ariaDisabled: 'true' };

let mounted: Record<string, unknown> | null = null;
let pageMounts = 0;

function show(page = '<main>the page</main>'): void {
  const children = createRawSnippet(() => ({
    render: () => page,
    setup: () => {
      pageMounts += 1;
    },
  }));
  mounted = mount(Layout, { target: document.body, props: { children } });
  flushSync();
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
}

// A macrotask runs after every promise reaction queued so far.
async function settle(): Promise<void> {
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  flushSync();
}

// A shell that holds each ask for the backend's state until the test gives the next one, and takes
// every start. Its backend gives the same answer about the data folder each time, or what the test's
// function gives.
function shellWithStates(
  location: LocationAnswer | (() => LocationAnswer | Promise<LocationAnswer>) = READY,
) {
  const asks: PromiseWithResolvers<BackendState>[] = [];
  let starts = 0;
  stubFetch(async () => {
    const answer = typeof location === 'function' ? await location() : location;
    return new Response(JSON.stringify(answer));
  });
  fakeShell((command) => {
    if (command === 'backend_address') {
      return ADDRESS;
    }
    if (command === 'start_backend') {
      starts += 1;
      return null;
    }
    if (command !== 'backend_state') {
      throw new Error(`the layout called ${command}`);
    }
    const ask = Promise.withResolvers<BackendState>();
    asks.push(ask);
    return ask.promise;
  });
  const give = async (
    phase: BackendPhase,
    revision: number,
    failure: ShellFailure | null = null,
  ): Promise<void> => {
    asks.at(-1)?.resolve({ phase, revision, failure });
    await settle();
  };
  return { asks, give, startsAsked: () => starts };
}

function hasFolderField(): boolean {
  return document.querySelector('[data-probe=setup-folder]') !== null;
}

function shownPhase(): string | null {
  return document.querySelector<HTMLElement>('[data-probe=backend-phase]')?.dataset.value ?? null;
}

function hasStartButton(): boolean {
  return document.querySelector('[data-probe=start-backend]') !== null;
}

function byQuery(query: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(query);
  if (found === null) {
    throw new Error(`no ${query} on the page`);
  }
  return found;
}

function startButton(): HTMLElement {
  return byQuery('[data-probe=start-backend]');
}

// The button with the focus on it, pressed: a click made by a script moves no focus.
function focusAndPress(): HTMLElement {
  const pressed = startButton();
  pressed.focus();
  pressed.click();
  flushSync();
  return pressed;
}

function stateOf(button: HTMLElement) {
  return {
    disabled: button.matches(':disabled'),
    ariaDisabled: button.getAttribute('aria-disabled'),
  };
}

// What has the keyboard's focus, null when nothing has it.
function focused(): Element | null {
  return document.activeElement === document.body ? null : document.activeElement;
}

// The only heading has the focus: the first-run screen's or the page's.
function expectFocusOnHeading(words: string): void {
  const headings = [...document.querySelectorAll('h1')];
  expect(headings.map(({ textContent }) => textContent)).toEqual([words]);
  // A window focuses a heading only with this; happy-dom focuses any element.
  expect(headings[0]?.getAttribute('tabindex')).toBe('-1');
  expect(focused()).toBe(headings[0]);
}

beforeEach(() => {
  setLocale('en');
  pageMounts = 0;
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
  localStorage.clear();
  document.body.replaceChildren();
});

test('the stored language is applied before the first render, and the page is shown', () => {
  localStorage.setItem('mythori.locale', 'ko');

  show();

  const label = document.querySelector('label')?.firstChild?.textContent ?? '';
  expect(isInScript('ko', label)).toBe(true);
  expect(getLocale()).toBe('ko');
  expect(document.querySelector('main')?.textContent).toBe('the page');
});

test('a start without a choice stores nothing', () => {
  show();

  expect(getLocale()).toBe('en');
  expect(localStorage.length).toBe(0);
});

describe('the backend under the page', () => {
  test('a backend that runs from the start shows no state, and the page is made once', async () => {
    const { give } = shellWithStates();
    show();

    await give('running', 1);

    expect(shownPhase()).toBeNull();
    expect(document.querySelector('main')?.textContent).toBe('the page');
    expect(pageMounts).toBe(1);
  });

  test('a page opened during the first start is not made again when it ends', async () => {
    const { give } = shellWithStates();
    show();

    await give('starting', 1);
    expect(shownPhase()).toBe('starting');
    expect(document.querySelector('main')?.textContent).toBe('the page');

    await give('running', 2);
    expect(shownPhase()).toBeNull();
    expect(pageMounts).toBe(1);
  });

  test('a backend that stopped is shown with its button, and the page is made anew once it runs', async () => {
    const { give } = shellWithStates();
    show();
    await give('running', 2);

    await give('stopped', 3, ENDED);
    expect(shownPhase()).toBe('stopped');
    expect(hasStartButton()).toBe(true);
    expect(pageMounts).toBe(1);

    await give('running', 5);
    expect(shownPhase()).toBeNull();
    expect(hasStartButton()).toBe(false);
    expect(pageMounts).toBe(2);
    expect(document.querySelectorAll('main')).toHaveLength(1);
  });

  test('without the desktop program no state is shown, and nothing is asked', async () => {
    show();
    await settle();

    expect(shownPhase()).toBeNull();
    expect(document.querySelector('main')?.textContent).toBe('the page');
    expect(pageMounts).toBe(1);

    // An ask made from now on would reach this shell.
    const { asks } = shellWithStates();
    await settle();
    expect(asks).toEqual([]);
  });

  test('a layout taken away asks no more', async () => {
    const { asks, give } = shellWithStates();
    show();
    await give('running', 1);
    expect(asks).toHaveLength(2);

    await takeAway();
    await give('stopped', 2, ENDED);

    expect(asks).toHaveLength(2);
  });
});

describe('the data folder before the page', () => {
  test('a folder that is needed is asked for, and the page is not shown', async () => {
    const { give } = shellWithStates(NEEDED);
    show();

    await give('running', 1);

    expect(hasFolderField()).toBe(true);
    expect(document.querySelector('main')).toBeNull();
    expect(pageMounts).toBe(0);
  });

  test('a folder that is open shows the page', async () => {
    const { give } = shellWithStates(READY);
    show();

    await give('running', 1);

    expect(hasFolderField()).toBe(false);
    expect(document.querySelector('main')?.textContent).toBe('the page');
  });
});

describe('the keyboard focus', () => {
  test('"Start again" keeps the focus until it leaves, then the heading under it takes it, and the new page\'s heading after the restart', async () => {
    const { give, startsAsked } = shellWithStates();
    show(PAGE_WITH_HEADING);
    await give('running', 2);
    await give('stopped', 3, ENDED);
    const oldHeading = byQuery('h1');

    const pressed = focusAndPress();
    expect(stateOf(pressed)).toEqual(BUSY);
    expect(focused()).toBe(pressed);

    // The shell has answered after this, and the state has not changed yet.
    pressed.click();
    await settle();
    expect(startsAsked()).toBe(1);
    expect(stateOf(pressed)).toEqual(BUSY);
    expect(focused()).toBe(pressed);
    pressed.click();
    await settle();
    expect(startsAsked()).toBe(1);

    await give('starting', 4);
    expect(hasStartButton()).toBe(false);
    expect(byQuery('h1')).toBe(oldHeading);
    expectFocusOnHeading('the page');

    await give('running', 5);
    expect(pageMounts).toBe(2);
    expect(oldHeading.isConnected).toBe(false);
    expectFocusOnHeading('the page');
  });

  test("a restart with no starting state seen: the new page's heading", async () => {
    const { give } = shellWithStates();
    show(PAGE_WITH_HEADING);
    await give('stopped', 3, ENDED);
    const oldHeading = byQuery('h1');

    focusAndPress();
    await settle();
    await give('running', 5);

    expect(hasStartButton()).toBe(false);
    expect(oldHeading.isConnected).toBe(false);
    expectFocusOnHeading('the page');
  });

  test('while the folder is read again after a restart, "Data folder" holds the focus, then the page\'s heading', async () => {
    const readAgain = Promise.withResolvers<LocationAnswer>();
    const answers = [READY, readAgain.promise];
    const { give } = shellWithStates(() => answers.shift() ?? READY);
    show(PAGE_WITH_HEADING);
    await give('stopped', 3, ENDED);

    focusAndPress();
    await settle();
    await give('running', 5);
    expect(byQuery('[data-probe=setup]').dataset.step).toBe('loading');
    expectFocusOnHeading('Data folder');

    readAgain.resolve(READY);
    await settle();
    expect(pageMounts).toBe(2);
    expectFocusOnHeading('the page');
  });

  test('over the first-run screen, "Start again" hands its focus to that screen\'s heading', async () => {
    const { give } = shellWithStates(NEEDED);
    show(PAGE_WITH_HEADING);
    await give('stopped', 3, ENDED);
    expect(hasFolderField()).toBe(true);

    focusAndPress();
    await give('starting', 4);

    expect(hasStartButton()).toBe(false);
    expectFocusOnHeading('Data folder');
  });

  test('a shell that falls silent takes "Start again" off the page: the heading under it', async () => {
    const { asks, give } = shellWithStates();
    show(PAGE_WITH_HEADING);
    await give('stopped', 3, ENDED);

    startButton().focus();
    asks.at(-1)?.reject({ code: 'no_answer', detail: 'no answer within 35 s' });
    await settle();

    expect(shownPhase()).toBe('unknown');
    expect(hasStartButton()).toBe(false);
    expectFocusOnHeading('the page');
  });

  test('a control of the page has the focus when the page is made anew: the new heading', async () => {
    const { give } = shellWithStates();
    show(PAGE_WITH_HEADING);
    await give('stopped', 3, ENDED);
    const control = byQuery('#in-page');
    control.focus();

    await give('starting', 4);
    expect(focused()).toBe(control);

    await give('running', 5);
    expect(control.isConnected).toBe(false);
    expectFocusOnHeading('the page');
  });

  test('a focus moved to the language select after the press stays there', async () => {
    const { give, startsAsked } = shellWithStates();
    show(PAGE_WITH_HEADING);
    await give('stopped', 3, ENDED);

    focusAndPress();
    const select = byQuery('select');
    select.focus();
    await settle();
    expect(startsAsked()).toBe(1);
    expect(focused()).toBe(select);

    await give('starting', 4);
    expect(focused()).toBe(select);
    await give('running', 5);
    expect(pageMounts).toBe(2);
    expect(focused()).toBe(select);
  });

  test('a focus on nothing stays on nothing', async () => {
    const { give, startsAsked } = shellWithStates();
    show(PAGE_WITH_HEADING);
    await give('stopped', 3, ENDED);

    startButton().click();
    await give('starting', 4);
    expect(startsAsked()).toBe(1);
    expect(hasStartButton()).toBe(false);
    expect(focused()).toBeNull();

    await give('running', 5);
    expect(pageMounts).toBe(2);
    expect(focused()).toBeNull();
  });

  test('a page with no such heading: "Start again" leaves and the focus is on nothing', async () => {
    // The page the window opens at is such a page today: the focus is lost there.
    const { give } = shellWithStates();
    show();
    await give('stopped', 3, ENDED);

    focusAndPress();
    await give('starting', 4);

    expect(hasStartButton()).toBe(false);
    expect(document.querySelector('main')?.textContent).toBe('the page');
    expect(focused()).toBeNull();
  });
});
