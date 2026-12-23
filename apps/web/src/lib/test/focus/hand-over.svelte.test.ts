// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import FocusBlocks from '../fakes/focus-blocks.svelte';

let page: Record<string, unknown> | null = null;

// The body names a place too: a piece that handed on a focus on nothing would find this one.
document.body.setAttribute('data-focus-to', 'page-head');

function show() {
  const shown = $state({
    inner: true,
    outer: true,
    opener: true,
    late: false,
    isOff: false,
    order: ['first', 'second', 'third'],
    source: true,
  });
  page = mount(FocusBlocks, { target: document.body, props: { shown } });
  flushSync();
  return shown;
}

function byId(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (found === null) {
    throw new Error(`no ${id} on the page`);
  }
  return found;
}

function focus(id: string): void {
  byId(id).focus();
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

test('a place that is switched off is passed over', async () => {
  const shown = show();
  focus('inner-button');

  shown.isOff = true;
  shown.inner = false;
  await settled();

  expect(focusedId()).toBe('outer-head');
});

test('a place whose focus does nothing is passed over', async () => {
  const shown = show();
  focus('inner-button');
  vi.spyOn(byId('opener'), 'focus').mockImplementation(() => {});

  shown.inner = false;
  await settled();

  expect(focusedId()).toBe('outer-head');
});

test('a place that passes the focus on at once has taken it', async () => {
  const shown = show();
  focus('inner-button');
  byId('opener').addEventListener('focus', () => focus('free'));

  shown.inner = false;
  await settled();

  expect(focusedId()).toBe('free');
});

test('a switched-off control that its own block names is passed over', async () => {
  const shown = show();
  focus('opener');
  byId('opener').parentElement?.setAttribute('data-focus-to', 'opener outer-head');

  shown.isOff = true;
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

test('ids on two lines are two ids', async () => {
  const shown = show();
  focus('inner-button');
  byId('inner-button').parentElement?.setAttribute('data-focus-to', 'missing\n\tfree');

  shown.inner = false;
  await settled();

  expect(focusedId()).toBe('free');
});

test('a block that an effect takes away hands the focus over', async () => {
  const shown = show();
  focus('mirrored-button');

  shown.source = false;
  // Every pending step of Svelte runs before a timer does.
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(document.getElementById('mirrored-button')).toBeNull();
  expect(focusedId()).toBe('page-head');
});

test('a control that stays keeps it', async () => {
  const shown = show();
  focus('free');

  shown.inner = false;
  await settled();

  expect(focusedId()).toBe('free');
});

test('a control that was moved gets the focus back, and the page is not scrolled', async () => {
  const shown = show();
  focus('first');
  const first = byId('first');
  const focusOfFirst = vi.spyOn(first, 'focus');

  shown.order = ['second', 'third', 'first'];
  flushSync();
  // The move dropped the focus: without that the row would prove nothing.
  expect(focusedId()).not.toBe('first');
  await tick();

  expect(document.activeElement).toBe(first);
  expect(focusOfFirst.mock.calls).toEqual([[{ preventScroll: true }]]);
});

test('a moved control does not take the focus from another', async () => {
  const shown = show();
  focus('first');

  shown.order = ['second', 'third', 'first'];
  flushSync();
  focus('free');
  await tick();

  expect(focusedId()).toBe('free');
});

test('a focus on nothing stays on nothing', async () => {
  const shown = show();
  expect(document.activeElement).toBe(document.body);
  const focusOfBody = vi.spyOn(document.body, 'focus');
  onTestFinished(() => focusOfBody.mockRestore());

  shown.inner = false;
  await settled();

  expect(document.activeElement).toBe(document.body);
  expect(focusOfBody).not.toHaveBeenCalled();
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
