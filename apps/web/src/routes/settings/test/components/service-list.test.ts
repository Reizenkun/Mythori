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
import { probe, wordsOf } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

const UNREACHABLE = failed({ kind: 'unreachable' });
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
function still(list: ListState, isGone = false): Services {
  return {
    list,
    busy: {},
    notes: {},
    isGone,
    isAdding: false,
    load: async () => {},
    add: async () => ({ kind: 'busy' }),
    check: async () => {},
    stop: () => {},
  };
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

function alertLines(): (string | null)[] {
  return [...document.querySelectorAll('[role=alert] > p')].map(wordsOf);
}

// The button beside the failure.
function retry(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('[role=alert] + button');
}

function emptyLine(): Element | null {
  return document.querySelector('body > p:not([data-probe])');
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

test('a check holds the button of its own card alone, and is told on that card', async () => {
  const { lists, checks, checkedIds } = showLoading();
  await lists.give(0, ok(TWO_CARDS));

  checkButton(1).click();
  flushSync();

  expect(checkedIds).toEqual([SECOND_ID]);
  expect(checkButton(0).disabled).toBe(false);
  expect(checkButton(1).disabled).toBe(true);
  expect(cards().map((article) => wordsOf(probe('service-busy', article)))).toEqual([
    null,
    'Checking the service',
  ]);

  await checks.give(0, ok(card({ id: SECOND_ID, status: 'ok' })));

  expect(checkButton(1).disabled).toBe(false);
  expect(probe('service-busy')).toBeNull();
  expect(wordsOf(probe('service-status', cards()[1]))).toBe('The service works');
});

test('a service that was gone when it was checked leaves the list, and a line says so', async () => {
  const { lists, checks } = showLoading();
  await lists.give(0, ok(TWO_CARDS));

  checkButton(0).click();
  await checks.give(0, refused(404, 'service.not_found'));

  expect(cards().map((article) => wordsOf(article.querySelector('h3')))).toEqual(['Second']);
  expect(wordsOf(probe('service-gone'))).toBe('This service is no longer there');
  expect(alertLines()).toEqual([]);
});

test('a service that is no longer there is told only while the state says so', async () => {
  show(still({ step: 'ready', services: [] }, true));
  expect(probe('service-gone')?.getAttribute('role')).toBe('status');
  expect(wordsOf(probe('service-gone'))).toBe('This service is no longer there');
  await takeAway();

  show(still({ step: 'ready', services: [] }, false));

  expect(probe('service-gone')).toBeNull();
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
    show(still({ step: 'ready', services: [] }, true));
    labels.push(wordsOf(probe('service-gone')), wordsOf(emptyLine()));

    expect(new Set(labels).size).toBe(6);
    for (const label of labels) {
      expect(isInScript(language, label ?? '')).toBe(true);
    }
  },
);
