// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { stubFetch } from '../../lib/test/fakes/fake-fetch.ts';
import Page from '../+page.svelte';

let mounted: Record<string, unknown> | null = null;

afterEach(async () => {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test('the first page takes the window back from the name another page gave it', () => {
  document.title = 'Mythori settings';
  stubFetch(() => Response.json({ status: 'ok' }));

  mounted = mount(Page, { target: document.body });
  flushSync();

  expect(document.title).toBe('Mythori');
});

test('the first page leads to the settings, and its own link is the current one', () => {
  setLocale('en');
  stubFetch(() => Response.json({ status: 'ok' }));

  mounted = mount(Page, { target: document.body });
  flushSync();

  const settings = document.querySelector('nav a[href="/settings"]');
  expect(settings?.textContent?.trim()).toBe('Settings');
  expect(settings?.hasAttribute('aria-current')).toBe(false);
  expect(document.querySelector('nav [aria-current=page]')?.getAttribute('href')).toBe('/');
  expect(document.querySelector('[data-probe=shell]')?.textContent).toBe('absent');
});
