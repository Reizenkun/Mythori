// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import HoldAdvice from '../../components/hold-advice.svelte';

let mounted: Record<string, unknown> | null = null;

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

test('says what to do about a model that waits, and leads to the settings', () => {
  mounted = mount(HoldAdvice, { target: document.body });
  flushSync();

  const advice = document.querySelector('[data-probe=holds-advice]');
  const link = document.querySelector('a[data-probe=holds-settings]');
  expect(advice?.textContent).toBe('Change the model, replace the key or check the service');
  expect(link?.getAttribute('href')).toBe('/settings');
  expect(link?.textContent).toBe('Open the settings');
});
