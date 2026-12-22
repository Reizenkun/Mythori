// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import Card from '../../components/service-card.svelte';
import { createServices } from '../../tools/services.svelte.ts';
import type { ServiceCard } from '../../types/services.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { probe, wordsOf } from '../fakes/on-screen.ts';
import { card } from '../fakes/service-cards.ts';

const OPEN_ADDRESS = 'http://10.0.0.5:8080/v1';

let mounted: Record<string, unknown> | null = null;

function show(service: ServiceCard): void {
  const services = createServices(heldDoors().doors);
  mounted = mount(Card, { target: document.body, props: { services, service } });
  flushSync();
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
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

test('a service without a key that asks for one is not told its key was refused', () => {
  show(card({ hasKey: false, status: 'error', statusDetail: 'key_rejected' }));

  expect(lines()).toEqual(['Main service', 'Anthropic', 'The service asks for a key', 'No key']);
  expect(document.body.textContent).not.toContain('did not accept');
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every label is of its script',
  async (language) => {
    const labels: (string | null)[] = [];

    show(card({ hasKey: true }));
    setLocale(language);
    flushSync();
    labels.push(wordsOf(probe('service-key')));
    await takeAway();
    show(card({ hasKey: false }));
    labels.push(wordsOf(probe('service-key')));

    expect(new Set(labels).size).toBe(2);
    for (const label of labels) {
      expect(isInScript(language, label ?? '')).toBe(true);
    }
  },
);
