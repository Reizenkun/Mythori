// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import PageLinks from '../../components/page-links.svelte';
import { isInScript } from '../languages/is-in-script.ts';

let mounted: Record<string, unknown> | null = null;

function show(current: 'work' | 'projects' | 'settings'): void {
  mounted = mount(PageLinks, { target: document.body, props: { current } });
  flushSync();
}

function links() {
  return [...document.querySelectorAll('nav a')].map((link) => ({
    address: link.getAttribute('href'),
    words: link.textContent?.trim() ?? '',
    current: link.getAttribute('aria-current'),
  }));
}

function sectionsName(): string {
  return document.querySelector('nav')?.getAttribute('aria-label') ?? '';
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

test('on the work page its own link is the current one', () => {
  show('work');

  expect(sectionsName()).toBe('Sections');
  expect(links()).toEqual([
    { address: '/work', words: 'Work progress', current: 'page' },
    { address: '/projects', words: 'Projects', current: null },
    { address: '/settings', words: 'Settings', current: null },
  ]);
});

test('on the settings page its own link is the current one', () => {
  show('settings');

  expect(links()).toEqual([
    { address: '/work', words: 'Work progress', current: null },
    { address: '/projects', words: 'Projects', current: null },
    { address: '/settings', words: 'Settings', current: 'page' },
  ]);
});

test('on the page of the projects its own link is the current one', () => {
  show('projects');

  expect(links()).toEqual([
    { address: '/work', words: 'Work progress', current: null },
    { address: '/projects', words: 'Projects', current: 'page' },
    { address: '/settings', words: 'Settings', current: null },
  ]);
});

test.each(['ru', 'zh-Hans', 'ko'] as const)('in %s every label is of its script', (language) => {
  show('work');

  setLocale(language);
  flushSync();

  const labels = [sectionsName(), ...links().map(({ words }) => words)];
  expect(new Set(labels).size).toBe(4);
  for (const label of labels) {
    expect(isInScript(language, label)).toBe(true);
  }
});
