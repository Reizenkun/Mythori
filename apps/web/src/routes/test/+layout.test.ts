// @vitest-environment happy-dom
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { getLocale, setLocale } from 'yapyak';
import { stubFetch } from '../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../lib/test/languages/is-in-script.ts';
import type { BackendPhase, BackendState, ShellFailure } from '../../lib/types/shell.ts';
import Layout from '../+layout.svelte';

const ENDED: ShellFailure = { code: 'ended', detail: 'exit code 1' };
const ADDRESS = { port: 4100, token: '0123456789abcdef'.repeat(4) };

const READY: LocationAnswer = { state: 'ready', folder: 'C:\\data' };
const NEEDED: LocationAnswer = { state: 'needed', suggested: 'C:\\data', earlier: null };

let mounted: Record<string, unknown> | null = null;
let pageMounts = 0;

function show(): void {
  const children = createRawSnippet(() => ({
    render: () => '<main>the page</main>',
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

// A shell that holds each ask for the backend's state until the test gives the next one. Its
// backend always gives the same answer about the data folder.
function shellWithStates(location: LocationAnswer = READY) {
  const asks: PromiseWithResolvers<BackendState>[] = [];
  stubFetch(() => new Response(JSON.stringify(location)));
  fakeShell((command) => {
    if (command === 'backend_address') {
      return ADDRESS;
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
  return { asks, give };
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
