// @vitest-environment happy-dom
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { getLocale, setLocale } from 'yapyak';
import { isInScript } from '../../lib/test/languages/is-in-script.ts';
import Layout from '../+layout.svelte';

let mounted: Record<string, unknown>;

function show(): void {
  const children = createRawSnippet(() => ({ render: () => '<main>the page</main>' }));
  mounted = mount(Layout, { target: document.body, props: { children } });
  flushSync();
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  await unmount(mounted);
  localStorage.clear();
  document.body.replaceChildren();
});

test('the stored language is applied before the first render, and the page is shown', () => {
  localStorage.setItem('mythori.locale', 'ko');

  show();

  const label = document.querySelector('label')?.firstChild?.textContent ?? '';
  expect(isInScript('ko', label)).toBe(true);
  expect(getLocale()).toBe('ko');
  expect(document.querySelector('main')?.textContent).toBe('the page');
});

test('a start without a choice stores nothing', () => {
  show();

  expect(getLocale()).toBe('en');
  expect(localStorage.length).toBe(0);
});
