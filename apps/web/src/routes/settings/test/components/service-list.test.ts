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
function still(list: ListState): Services {
  return { list, load: async () => {}, stop: () => {} };
}

function heading(): HTMLElement | null {
  return document.querySelector<HTMLElement>('h2');
}

function cards(): Element[] {
  return [...document.querySelectorAll('article')];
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
    flushSync();

    expect(retry()).toBeNull();
    expect(document.activeElement).toBe(heading());
    expect(lists.count).toBe(2);
  });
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
    show(still({ step: 'ready', services: [] }));
    labels.push(wordsOf(heading()), wordsOf(emptyLine()));

    expect(new Set(labels).size).toBe(6);
    for (const label of labels) {
      expect(isInScript(language, label ?? '')).toBe(true);
    }
  },
);
