// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import Card from '../../components/service-card.svelte';
import { createServices } from '../../tools/services.svelte.ts';
import type { ServiceCard } from '../../types/services.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { probe, wordsOf } from '../fakes/on-screen.ts';
import { card } from '../fakes/service-cards.ts';

const OPEN_ADDRESS = 'http://10.0.0.5:8080/v1';

let mounted: Record<string, unknown> | null = null;

function show(service: ServiceCard, services = createServices(heldDoors().doors)): void {
  mounted = mount(Card, { target: document.body, props: { services, service, tohead: () => {} } });
  flushSync();
}

// The card of the only service of a list that is ready, over stand-in doors: it follows the list.
async function showReady() {
  const { doors, lists, checks } = heldDoors();
  const services = createServices(doors);
  services.load();
  await lists.give(0, ok([card()]));
  mounted = mount(Card, {
    target: document.body,
    props: {
      services,
      tohead: () => {},
      get service() {
        const [service] = services.list.step === 'ready' ? services.list.services : [];
        return service ?? card();
      },
    },
  });
  flushSync();
  return { lists, checks };
}

// The same card with its check under way.
async function showChecking() {
  const held = await showReady();
  press();
  return held;
}

function press(): void {
  checkButton()?.click();
  flushSync();
}

function region(): Element | null {
  return document.querySelector('article > [role=status]');
}

// The elements whose words name this one, in their order.
function namedBy(element: Element | null): (Element | null)[] {
  const ids = element?.getAttribute('aria-labelledby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id));
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
}

function checkButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('button[data-probe=service-check]');
}

function noteLines(): (string | null)[] {
  return [...document.querySelectorAll('[data-probe=service-note] > p')].map(wordsOf);
}

function lines(): (string | null)[] {
  const found = document.querySelectorAll('article > h3, article > p, article > [role=status] > p');
  return [...found].map(wordsOf);
}

beforeEach(() => {
  setLocale('en');
});

afterEach(takeAway);

test('a service without an address and with a key', () => {
  show(card({ status: 'ok' }));

  expect(lines()).toEqual(['Main service', 'Anthropic', 'The service works', 'Key saved']);
  expect(probe('service-status')?.dataset.value).toBe('ok');
  expect(probe('service-key')?.dataset.value).toBe('saved');
});

test('a service at an address that protects what is sent has no warning', () => {
  const baseUrl = 'https://models.example/v1';

  show(card({ baseUrl }));

  expect(lines()).toEqual(['Main service', 'Anthropic', baseUrl, 'Not checked yet', 'Key saved']);
});

test('a service without a key, at an address that protects nothing', () => {
  show(
    card({
      kind: 'openai-compatible',
      baseUrl: OPEN_ADDRESS,
      hasKey: false,
      isPlainHttpOutside: true,
    }),
  );

  expect(lines()).toEqual([
    'Main service',
    'Other service',
    OPEN_ADDRESS,
    'Data sent to this address is not protected',
    'Not checked yet',
    'No key',
  ]);
  expect(probe('service-status')?.dataset.value).toBe('unchecked');
  expect(probe('service-key')?.dataset.value).toBe('none');
});

test('a service without a key that asks for one is not told its key was refused', () => {
  show(card({ hasKey: false, status: 'error', statusDetail: 'key_rejected' }));

  expect(lines()).toEqual(['Main service', 'Anthropic', 'The service asks for a key', 'No key']);
  expect(document.body.textContent).not.toContain('did not accept');
});

test.each([
  {
    end: 'a key that is not accepted',
    found: card({ status: 'error', statusDetail: 'key_rejected' }),
    words: 'The service did not accept the key',
  },
  { end: 'a service that works', found: card({ status: 'ok' }), words: 'The service works' },
])('one region tells a check from before its start to its end: $end', async ({ found, words }) => {
  const { checks } = await showReady();
  const before = region();
  expect(wordsOf(before)).toBe('Not checked yet');

  press();
  expect(region()).toBe(before);
  expect(wordsOf(before)).toBe('Checking the service');
  expect(probe('service-busy')?.dataset.value).toBe('check');
  expect(probe('service-status')).toBeNull();
  await checks.give(0, ok(found));

  expect(region()).toBe(before);
  expect(wordsOf(before)).toBe(words);
  expect(probe('service-busy')).toBeNull();
});

test('the button keeps the focus through its check, and a press meanwhile asks nothing', async () => {
  const { checks } = await showReady();
  expect(checkButton()?.getAttribute('aria-disabled')).toBeNull();

  press();
  expect(checkButton()?.disabled).toBe(false);
  expect(checkButton()?.getAttribute('aria-disabled')).toBe('true');
  press();
  expect(checks.count).toBe(1);
  await checks.give(0, ok(card({ status: 'ok' })));

  expect(checkButton()?.getAttribute('aria-disabled')).toBeNull();
  press();
  expect(checks.count).toBe(2);
});

test('the card is named by its service, and the button by the service and its own word', () => {
  show(card({ name: 'Main service' }));

  const heading = document.querySelector('h3');
  expect(wordsOf(heading)).toBe('Main service');
  expect(namedBy(document.querySelector('article'))).toEqual([heading]);
  expect(namedBy(checkButton())).toEqual([heading, checkButton()]);
});

test('a check with no result is not called a failed one beside a status that came anew', async () => {
  const { lists, checks } = await showChecking();
  await checks.give(0, failed({ kind: 'timeout' }));
  expect(wordsOf(probe('service-status'))).toBe('Not checked yet');

  await lists.give(1, ok([card({ status: 'ok' })]));

  expect(wordsOf(probe('service-status'))).toBe('The service works');
  expect(noteLines()).toEqual([
    'The check gave no result. Check again',
    'The data service did not answer in 30 seconds',
  ]);
  expect(document.body.textContent).not.toContain('The service could not be checked');
});

test('a check that was refused leaves a note with its reason and the code', async () => {
  const { checks } = await showChecking();
  expect(probe('service-note')).toBeNull();

  await checks.give(0, refused(500, 'server.unexpected'));

  expect(probe('service-note')?.getAttribute('role')).toBe('alert');
  expect(noteLines()).toEqual([
    'The service could not be checked',
    'The data service ran into an error',
  ]);
  const detail = document.querySelector<HTMLElement>(
    '[data-probe=service-note] [data-probe=technical-detail]',
  );
  expect(wordsOf(detail)).toBe('server.unexpected');
  expect(detail?.lang).toBe('en');
});

test('a service that changed during its check is told in one line', async () => {
  const { checks } = await showChecking();

  await checks.give(0, refused(409, 'service.changed'));

  expect(noteLines()).toEqual(['The service changed during the check. Check it again']);
  expect(probe('technical-details')).toBeNull();
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every label is of its script',
  async (language) => {
    const labels: (string | null)[] = [];

    show(card({ hasKey: true }));
    setLocale(language);
    flushSync();
    labels.push(wordsOf(probe('service-key')), wordsOf(checkButton()));
    await takeAway();
    show(card({ hasKey: false }));
    labels.push(wordsOf(probe('service-key')));

    expect(new Set(labels).size).toBe(3);
    for (const label of labels) {
      expect(isInScript(language, label ?? '')).toBe(true);
    }
  },
);
