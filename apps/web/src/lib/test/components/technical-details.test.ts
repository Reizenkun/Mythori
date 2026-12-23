// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import TechnicalDetails from '../../components/technical-details.svelte';
import { isInScript } from '../languages/is-in-script.ts';

let mounted: Record<string, unknown> | null = null;

function show(detail: string | null, isEnglish: boolean): void {
  mounted = mount(TechnicalDetails, { target: document.body, props: { detail, isEnglish } });
  flushSync();
}

function details(): HTMLDetailsElement | null {
  return document.querySelector<HTMLDetailsElement>('details[data-probe=technical-details]');
}

function detail(): HTMLElement | null {
  return document.querySelector<HTMLElement>('p[data-probe=technical-detail]');
}

function summary(): HTMLElement | null {
  return document.querySelector<HTMLElement>('summary');
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
});

test.each([null, '', '  '])('a detail without words shows nothing: %j', (text) => {
  show(text, true);

  expect(document.body.childElementCount).toBe(0);
  expect(document.body.textContent?.trim()).toBe('');
});

test('a detail is in the page under its heading, and the block is closed', () => {
  show('service.in_use', true);

  expect(details()?.hasAttribute('open')).toBe(false);
  expect(summary()?.textContent).toBe('Technical details');
  expect(detail()?.textContent).toBe('service.in_use');
});

test('an English detail is marked as English, and its heading is not', () => {
  setLocale('ru');

  show('exit code 1', true);

  expect(detail()?.getAttribute('lang')).toBe('en');
  expect(summary()?.hasAttribute('lang')).toBe(false);
  expect(details()?.hasAttribute('lang')).toBe(false);
});

test('a detail in no known language has no mark', () => {
  show('D:\\папка', false);

  expect(detail()?.textContent).toBe('D:\\папка');
  expect(detail()?.hasAttribute('lang')).toBe(false);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)('in %s the heading is of its script', (language) => {
  show('exit code 1', true);

  setLocale(language);
  flushSync();

  expect(isInScript(language, summary()?.textContent ?? '')).toBe(true);
  expect(detail()?.textContent).toBe('exit code 1');
});
