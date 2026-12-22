// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import Card from '../../components/service-card.svelte';
import { createServices } from '../../tools/services.svelte.ts';
import type { ServiceCard } from '../../types/services.ts';
import { ok, refused } from '../fakes/api-answers.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { probe, wordsOf } from '../fakes/on-screen.ts';
import { card } from '../fakes/service-cards.ts';

const OPEN_ADDRESS = 'http://10.0.0.5:8080/v1';

let mounted: Record<string, unknown> | null = null;

function show(service: ServiceCard, services = createServices(heldDoors().doors)): void {
  mounted = mount(Card, { target: document.body, props: { services, service } });
  flushSync();
}

// The card over stand-in doors, in a list that is ready, with its check under way.
async function showChecking() {
  const { doors, lists, checks } = heldDoors();
  const services = createServices(doors);
  services.load();
  await lists.give(0, ok([card()]));
  show(card(), services);
  checkButton()?.click();
  flushSync();
  return checks;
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
  return [...document.querySelectorAll('article > h3, article > p')].map(wordsOf);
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

test('a check is told in a region that was there before it and stays after it', async () => {
  const checks = await showChecking();
  const region = probe('service-busy')?.parentElement ?? null;
  expect(region?.getAttribute('role')).toBe('status');
  expect(probe('service-busy')?.dataset.value).toBe('check');
  expect(wordsOf(region)).toBe('Checking the service');
  expect(checkButton()?.disabled).toBe(true);

  await checks.give(0, ok(card({ status: 'ok' })));
  expect(region?.isConnected).toBe(true);
  expect(region?.childElementCount).toBe(0);
  expect(checkButton()?.disabled).toBe(false);
  checkButton()?.click();
  flushSync();

  expect(wordsOf(region)).toBe('Checking the service');
});

test('a check that was refused leaves a note with its reason and the code', async () => {
  const checks = await showChecking();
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
  const checks = await showChecking();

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
