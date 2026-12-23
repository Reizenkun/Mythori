// @vitest-environment happy-dom
import { type ComponentProps, flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import ReadingFailure from '../../components/reading-failure.svelte';
import { isInScript } from '../languages/is-in-script.ts';

let mounted: Record<string, unknown> | null = null;

function show(given: Partial<ComponentProps<typeof ReadingFailure>>) {
  const onretry = vi.fn();
  const props = { words: 'The list did not load', trouble: null, isOut: false, onretry, ...given };
  mounted = mount(ReadingFailure, { target: document.body, props });
  flushSync();
  return onretry;
}

function lines(): (string | null)[] {
  return [...document.querySelectorAll('[role=alert] > p')].map(({ textContent }) => textContent);
}

function button(): HTMLButtonElement | null {
  return document.querySelector('button');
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

test('tells what was not read and why, with the technical details', () => {
  const refusal = { httpStatus: 500, code: 'server.unexpected', details: {} };
  show({ trouble: { status: 'refused', refusal } });

  expect(lines()).toEqual(['The list did not load', 'The data service ran into an error']);
  expect(document.querySelector('[data-probe=technical-detail]')?.textContent).toBe(
    'server.unexpected',
  );
});

test('without a reason tells the words alone', () => {
  show({});

  expect(lines()).toEqual(['The list did not load']);
  expect(document.querySelector('details')).toBeNull();
});

test('"Try again" asks for one more try', () => {
  const onretry = show({});
  expect(button()?.textContent?.trim()).toBe('Try again');
  expect(button()?.hasAttribute('aria-disabled')).toBe(false);

  button()?.click();

  expect(onretry).toHaveBeenCalledOnce();
});

test('"Try again" is busy while the new try is out, and can keep the focus', () => {
  show({ isOut: true });

  expect(button()?.getAttribute('aria-disabled')).toBe('true');
  expect(button()?.disabled).toBe(false);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)('in %s the button is of its script', (language) => {
  show({});

  setLocale(language);
  flushSync();

  expect(isInScript(language, button()?.textContent ?? '')).toBe(true);
});
