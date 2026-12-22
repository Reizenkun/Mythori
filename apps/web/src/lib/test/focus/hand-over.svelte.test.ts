// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, expect, test } from 'vitest';
import FocusBlocks from '../fakes/focus-blocks.svelte';

let page: Record<string, unknown> | null = null;

// The body names a place too: a piece that handed on a focus on nothing would find this one.
document.body.setAttribute('data-focus-to', 'page-head');

function show() {
  const shown = $state({ inner: true, outer: true, opener: true, late: false, isOff: false });
  page = mount(FocusBlocks, { target: document.body, props: { shown } });
  flushSync();
  return shown;
}

function focus(id: string): void {
  document.getElementById(id)?.focus();
  expect(focusedId()).toBe(id);
}

function focusedId(): string | undefined {
  return document.activeElement?.id;
}

// The change is on the page, and the hand-over that follows it is done.
async function settled(): Promise<void> {
  flushSync();
  await tick();
}

afterEach(async () => {
  if (page !== null) {
    await unmount(page);
    page = null;
  }
  document.body.replaceChildren();
});

test('the nearest block names the place', async () => {
  const shown = show();
  focus('inner-button');

  shown.inner = false;
  await settled();

  expect(focusedId()).toBe('opener');
});

test('a place that cannot take the focus is passed over', async () => {
  const shown = show();
  focus('inner-button');

  shown.isOff = true;
  shown.inner = false;
  await settled();

  expect(focusedId()).toBe('outer-head');
});

test('a place that left with the control is passed over', async () => {
  const shown = show();
  focus('inner-button');

  shown.opener = false;
  shown.inner = false;
  await settled();

  expect(document.getElementById('inner-head')).toBeNull();
  expect(focusedId()).toBe('outer-head');
});

test('a place that comes with the same change takes it', async () => {
  const shown = show();
  focus('outer-button');

  shown.outer = false;
  shown.late = true;
  await settled();

  expect(focusedId()).toBe('late-home');
});

test('the whole section leaves and no place of it is left', async () => {
  const shown = show();
  focus('inner-button');

  shown.outer = false;
  await settled();

  expect(focusedId()).toBe('page-head');
});

test('a control that stays keeps it', async () => {
  const shown = show();
  focus('free');

  shown.inner = false;
  await settled();

  expect(focusedId()).toBe('free');
});

test('a focus on nothing stays on nothing', async () => {
  const shown = show();
  expect(document.activeElement).toBe(document.body);

  shown.inner = false;
  await settled();

  expect(document.activeElement).toBe(document.body);
});

test('a focus that another control took after the removal stays there', async () => {
  const shown = show();
  focus('inner-button');

  shown.inner = false;
  flushSync();
  expect(document.activeElement).toBe(document.body);
  focus('free');
  await tick();

  expect(focusedId()).toBe('free');
});

test('a component that is gone hands nothing over', async () => {
  const shown = show();
  focus('inner-button');

  shown.inner = false;
  flushSync();
  const gone = page === null ? undefined : unmount(page);
  page = null;
  const stranger = document.createElement('button');
  stranger.id = 'opener';
  document.body.append(stranger);
  await gone;
  await tick();

  expect(document.getElementById('opener')).toBe(stranger);
  expect(document.activeElement).toBe(document.body);
});

test('a focused control that is switched off and stays hands it over', async () => {
  const shown = show();
  focus('opener');

  shown.isOff = true;
  await settled();

  expect(focusedId()).toBe('outer-head');
});
