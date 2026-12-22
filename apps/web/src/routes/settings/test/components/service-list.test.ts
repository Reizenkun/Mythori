// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import ServiceList from '../../components/service-list.svelte';
import { createServices } from '../../tools/services.svelte.ts';
import type { ListState, Services } from '../../types/services.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { probe, settle, wordsOf } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

const UNREACHABLE = failed({ kind: 'unreachable' });
const TIMEOUT = failed({ kind: 'timeout' });
const NOT_FOUND = refused(404, 'service.not_found');
const UNPROTECTED = 'Data sent to this address is not protected';

const TWO_CARDS = [
  card({ id: FIRST_ID, name: 'First', kind: 'openai', status: 'ok' }),
  card({
    id: SECOND_ID,
    name: 'Second',
    kind: 'openai-compatible',
    baseUrl: 'http://10.0.0.5:8080/v1',
    hasKey: false,
    isPlainHttpOutside: true,
  }),
];

let mounted: Record<string, unknown> | null = null;

function show(services: Services): void {
  mounted = mount(ServiceList, { target: document.body, props: { services } });
  flushSync();
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
}

// The list over stand-in doors, asked for once.
function showLoading() {
  const held = heldDoors();
  const services = createServices(held.doors);
  show(services);
  services.load();
  flushSync();
  return held;
}

// The services in one state, with nothing behind them.
function still(
  list: ListState,
  rest: Partial<Pick<Services, 'gone' | 'stale' | 'isReading'>> = {},
): Services {
  return {
    list,
    busy: {},
    notes: {},
    isAdding: false,
    gone: [],
    stale: null,
    isReading: false,
    ...rest,
    load: async () => {},
    add: async () => ({ kind: 'busy' }),
    check: async () => {},
    replaceKey: async () => 'busy',
    remove: async () => {},
    reread: async () => {},
    stop: () => {},
  };
}

// A list of two services that could not be read again after a check with no result.
async function showStale() {
  const held = showLoading();
  await held.lists.give(0, ok(TWO_CARDS));
  checkButton(0).click();
  await held.checks.give(0, TIMEOUT);
  await held.lists.give(1, TIMEOUT);
  return held;
}

// The same list, asked for again by a press that put the focus on its button.
async function showRereading() {
  const held = await showStale();
  reread()?.focus();
  reread()?.click();
  flushSync();
  return held;
}

function cards(): Element[] {
  return [...document.querySelectorAll('article')];
}

// The button that checks the service of this card, the first being 0.
function checkButton(index: number): HTMLButtonElement {
  const button = cards()[index]?.querySelector<HTMLButtonElement>('[data-probe=service-check]');
  if (!button) {
    throw new Error(`no button to check the service of card ${index}`);
  }
  return button;
}

function heading(): HTMLElement | null {
  return document.querySelector<HTMLElement>('h2');
}

// The button beside a list that may be old.
function reread(): HTMLElement | null {
  return probe('services-reread');
}

function goneLines(): (string | null)[] {
  const found = document.querySelectorAll(
    '[data-probe=services-status] > [data-probe=service-gone]',
  );
  return [...found].map(wordsOf);
}

// The elements whose words name this one, in their order.
function namedBy(element: Element): (Element | null)[] {
  const ids = element.getAttribute('aria-labelledby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id));
}

function alertLines(): (string | null)[] {
  return [...document.querySelectorAll('[role=alert] > p')].map(wordsOf);
}

// The button beside the failure.
function retry(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('[role=alert] + button');
}

function emptyLine(): Element | null {
  return document.querySelector('section > p:not([data-probe])');
}

beforeEach(() => {
  setLocale('en');
});

afterEach(takeAway);

describe('the list', () => {
  test('is told as loading in a region that stays when the words go', async () => {
    const { lists } = showLoading();
    const region = probe('services-status');
    expect(region?.getAttribute('role')).toBe('status');
    expect(wordsOf(region)).toBe('Loading the model services');

    await lists.give(0, ok(TWO_CARDS));

    expect(region?.isConnected).toBe(true);
    expect(region?.childElementCount).toBe(0);
    expect(wordsOf(region)).toBe('');
  });

  test('shows each service with its name, kind, status and key', async () => {
    const { lists } = showLoading();
    await lists.give(0, ok(TWO_CARDS));

    const shown = cards().map((article) => ({
      name: wordsOf(article.querySelector('h3')),
      kind: wordsOf(article.querySelector('h3 + p')),
      status: wordsOf(probe('service-status', article)),
      key: wordsOf(probe('service-key', article)),
      isUnprotected: article.textContent?.includes(UNPROTECTED),
    }));

    expect(shown).toEqual([
      {
        name: 'First',
        kind: 'OpenAI',
        status: 'The service works',
        key: 'Key saved',
        isUnprotected: false,
      },
      {
        name: 'Second',
        kind: 'Other service',
        status: 'Not checked yet',
        key: 'No key',
        isUnprotected: true,
      },
    ]);
    expect(emptyLine()).toBeNull();
  });

  test('without a service says so', async () => {
    const { lists } = showLoading();
    expect(emptyLine()).toBeNull();

    await lists.give(0, ok([]));

    expect(cards()).toEqual([]);
    expect(wordsOf(emptyLine())).toBe('No model services yet');
  });

  test('that did not load names the reason, and a press loads it', async () => {
    const { lists } = showLoading();
    await lists.give(0, UNREACHABLE);
    expect(alertLines()).toEqual([
      'The model services did not load',
      'No connection to the data service',
    ]);
    expect(probe('technical-details')).toBeNull();
    expect(wordsOf(probe('services-status'))).toBe('');
    expect(wordsOf(retry())).toBe('Try again');

    retry()?.click();
    flushSync();
    expect(alertLines()).toEqual([]);
    expect(wordsOf(probe('services-status'))).toBe('Loading the model services');
    await lists.give(1, ok(TWO_CARDS));

    expect(cards()).toHaveLength(2);
    expect(alertLines()).toEqual([]);
  });

  test('that was refused shows the code among the technical details', () => {
    show(still({ step: 'failed', trouble: refused(500, 'server.unexpected') }));

    expect(alertLines()).toEqual([
      'The model services did not load',
      'The data service ran into an error',
    ]);
    const detail = document.querySelector<HTMLElement>(
      '[role=alert] [data-probe=technical-detail]',
    );
    expect(wordsOf(detail)).toBe('server.unexpected');
    expect(detail?.lang).toBe('en');
  });
});

describe('the focus', () => {
  test('can be put on the heading, and never on the region', () => {
    show(still({ step: 'loading' }));

    expect(wordsOf(heading())).toBe('Model services');
    expect(heading()?.getAttribute('tabindex')).toBe('-1');
    expect(probe('services-status')?.hasAttribute('tabindex')).toBe(false);
  });

  test('goes to the heading when a press takes "Try again" off the page', async () => {
    const { lists } = showLoading();
    await lists.give(0, UNREACHABLE);
    retry()?.focus();
    expect(document.activeElement).toBe(retry());

    retry()?.click();
    await settle();

    expect(retry()).toBeNull();
    expect(document.activeElement).toBe(heading());
    expect(lists.count).toBe(2);
  });
});

test('a check holds the button of its own card alone, and is told on that card', async () => {
  const { lists, checks, checkedIds } = showLoading();
  await lists.give(0, ok(TWO_CARDS));

  checkButton(1).click();
  flushSync();

  expect(checkedIds).toEqual([SECOND_ID]);
  expect(checkButton(0).getAttribute('aria-disabled')).toBeNull();
  expect(checkButton(1).getAttribute('aria-disabled')).toBe('true');
  expect(checkButton(0).disabled).toBe(false);
  expect(checkButton(1).disabled).toBe(false);
  expect(cards().map((article) => wordsOf(probe('service-busy', article)))).toEqual([
    null,
    'Checking the service',
  ]);

  await checks.give(0, ok(card({ id: SECOND_ID, status: 'ok' })));

  expect(checkButton(1).getAttribute('aria-disabled')).toBeNull();
  expect(probe('service-busy')).toBeNull();
  expect(wordsOf(probe('service-status', cards()[1]))).toBe('The service works');
});

test('the button of each card is named by its own service', async () => {
  const { lists } = showLoading();
  await lists.give(0, ok(TWO_CARDS));

  const named = [namedBy(checkButton(0)), namedBy(checkButton(1))];

  expect(new Set(named.flat()).size).toBe(4);
  expect(named.map((elements) => elements.map(wordsOf))).toEqual([
    ['First', 'Check'],
    ['Second', 'Check'],
  ]);
});

test('services that were gone when they were checked are named until the next check', async () => {
  const third = card({ id: '5b7d2c90-1e3a-4f46-9c08-7a6e4d1b3f33', name: 'Third' });
  const { lists, checks } = showLoading();
  await lists.give(0, ok([...TWO_CARDS, third]));
  const region = probe('services-status');
  expect(goneLines()).toEqual([]);
  checkButton(0).click();
  checkButton(1).click();

  await checks.give(0, NOT_FOUND);
  expect(goneLines()).toEqual(['The service First is no longer there']);
  await checks.give(1, NOT_FOUND);

  expect(probe('services-status')).toBe(region);
  expect(goneLines()).toEqual([
    'The service First is no longer there',
    'The service Second is no longer there',
  ]);
  expect(cards().map((article) => wordsOf(article.querySelector('h3')))).toEqual(['Third']);
  expect(alertLines()).toEqual([]);

  checkButton(0).click();
  flushSync();

  expect(goneLines()).toEqual([]);
});

describe('a deleted service', () => {
  // The list with the delete of its first service under way, by presses that gave each button the
  // focus.
  async function showDeleting() {
    const held = showLoading();
    await held.lists.give(0, ok(TWO_CARDS));
    pressIn(0, ':scope > button[id$=-delete]');
    pressIn(0, '[data-probe=delete-confirm]');
    await settle();
    expect(held.removedIds).toEqual([FIRST_ID]);
    return held;
  }

  function pressIn(index: number, selector: string): void {
    const button = cards()[index]?.querySelector<HTMLButtonElement>(selector);
    button?.focus();
    button?.click();
    flushSync();
  }

  test('is told by its name in the region that was there, and the heading takes the focus', async () => {
    const { removes } = await showDeleting();
    const region = probe('services-status');
    expect(goneLines()).toEqual([]);

    await removes.give(0, ok({ ok: true }));

    expect(cards().map((article) => wordsOf(article.querySelector('h3')))).toEqual(['Second']);
    expect(probe('services-status')).toBe(region);
    expect(goneLines()).toEqual(['The service First is no longer there']);
    expect(alertLines()).toEqual([]);
    expect(document.activeElement).toBe(heading());
  });

  test('leaves the focus where the user moved it meanwhile', async () => {
    const { removes } = await showDeleting();
    const other = checkButton(1);
    other.focus();

    await removes.give(0, ok({ ok: true }));

    expect(cards()).toHaveLength(1);
    expect(document.activeElement).toBe(other);
  });

  test('is told, and the heading takes the focus, also when only the list knows of it', async () => {
    const { lists, removes } = await showDeleting();
    await removes.give(0, TIMEOUT);
    expect(cards()).toHaveLength(2);

    await lists.give(1, ok(TWO_CARDS.slice(1)));

    expect(cards()).toHaveLength(1);
    expect(goneLines()).toEqual(['The service First is no longer there']);
    expect(document.activeElement).toBe(heading());
  });
});

test('two gone services of one name have a line each', () => {
  show(still({ step: 'ready', services: [] }, { gone: ['First', 'First'] }));

  expect(goneLines()).toHaveLength(2);
});

describe('a list that could not be read again', () => {
  test('is said to be old, above the cards that stay', async () => {
    await showStale();

    const block = probe('services-stale');
    expect(block?.getAttribute('role')).toBe('alert');
    expect([...(block?.children ?? [])].map(wordsOf)).toEqual([
      'The list may be out of date',
      'The data service did not answer in 30 seconds',
    ]);
    expect(cards()).toHaveLength(2);
    const place = block?.compareDocumentPosition(cards()[0] ?? document.body);
    expect(place).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(wordsOf(reread())).toBe('Try again');
    expect(reread()?.getAttribute('aria-disabled')).toBeNull();
    expect(wordsOf(probe('services-status'))).toBe('');
  });

  test('shows the code of a refusal among the technical details', () => {
    const stale = refused(500, 'server.unexpected');

    show(still({ step: 'ready', services: [card()] }, { stale }));

    const detail = document.querySelector<HTMLElement>(
      '[data-probe=services-stale] [data-probe=technical-detail]',
    );
    expect(wordsOf(detail)).toBe('server.unexpected');
    expect(detail?.lang).toBe('en');
  });

  test('is asked for again under the focus, once', async () => {
    const { lists } = await showRereading();

    expect(wordsOf(probe('services-status'))).toBe('Loading the list again');
    expect(reread()?.getAttribute('aria-disabled')).toBe('true');
    expect(reread()?.hasAttribute('disabled')).toBe(false);
    expect(document.activeElement).toBe(reread());
    expect(lists.count).toBe(3);
    reread()?.click();
    flushSync();

    expect(lists.count).toBe(3);
  });

  test('stays so when that fails too, and the button keeps the focus', async () => {
    const { lists } = await showRereading();

    await lists.give(2, TIMEOUT);

    expect(probe('services-stale')).not.toBeNull();
    expect(wordsOf(probe('services-status'))).toBe('');
    expect(reread()?.getAttribute('aria-disabled')).toBeNull();
    expect(document.activeElement).toBe(reread());
  });

  test('leaves the focus alone when that fails, also where nothing has it', async () => {
    const { lists } = await showRereading();
    reread()?.blur();

    await lists.give(2, TIMEOUT);

    expect(document.activeElement).toBe(document.body);
  });

  test('is current again after a good answer, and the heading takes the focus', async () => {
    const { lists } = await showRereading();

    await lists.give(2, ok(TWO_CARDS));

    expect(probe('services-stale')).toBeNull();
    expect(reread()).toBeNull();
    expect(wordsOf(probe('services-status'))).toBe('');
    expect(document.activeElement).toBe(heading());
  });

  test('leaves the focus where the user put it meanwhile', async () => {
    const { lists } = await showRereading();
    checkButton(1).focus();

    await lists.give(2, ok(TWO_CARDS));

    expect(probe('services-stale')).toBeNull();
    expect(document.activeElement).toBe(checkButton(1));
  });
});

test('a list read again after a check is not told as loading while it is current', () => {
  show(still({ step: 'ready', services: [card()] }, { isReading: true }));

  expect(wordsOf(probe('services-status'))).toBe('');
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every label is of its script',
  async (language) => {
    setLocale(language);
    const labels: (string | null)[] = [];

    show(still({ step: 'loading' }));
    labels.push(wordsOf(probe('services-status')));
    await takeAway();
    show(still({ step: 'failed', trouble: UNREACHABLE }));
    labels.push(...alertLines(), wordsOf(retry()));
    await takeAway();
    show(still({ step: 'ready', services: [] }, { gone: ['First'] }));
    labels.push(wordsOf(heading()), wordsOf(emptyLine()), ...goneLines());
    await takeAway();
    show(still({ step: 'ready', services: [] }, { stale: UNREACHABLE, isReading: true }));
    labels.push(alertLines()[0] ?? null, wordsOf(probe('services-status')));
    expect(isInScript(language, wordsOf(reread()) ?? '')).toBe(true);

    expect(new Set(labels).size).toBe(9);
    for (const label of labels) {
      expect(isInScript(language, label ?? '')).toBe(true);
    }
  },
);
