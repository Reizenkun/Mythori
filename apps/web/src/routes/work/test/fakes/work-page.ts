import type { RunState } from '@mythori/shared/types/runs.ts';
import { flushSync, mount, unmount } from 'svelte';
import { expect } from 'vitest';
import { REREAD_GAP_MS } from '../../../../lib/tools/events/index.ts';
import Page from '../../+page.svelte';
import { backend, PING } from './backend.ts';
import { pass } from './clock.ts';
import { snapshotOf } from './snapshot.ts';

let mounted: Record<string, unknown> | null = null;

/** Puts the work page into the document. */
export function show(): void {
  mounted = mount(Page, { target: document.body });
  flushSync();
}

/** Takes the page away, when one is there. */
export async function takeAway(): Promise<void> {
  if (mounted !== null) {
    const page = mounted;
    mounted = null;
    await unmount(page);
  }
}

/** The page with its first reading out and the stream's connection made, with no frame yet. */
export async function opened() {
  const served = backend();
  show();
  await pass(0);
  expect(served.readings).toHaveLength(1);
  expect(served.streams).toHaveLength(1);
  return served;
}

/**
 * The page on a live stream, with nothing out: readings 0 and 1, of the start and of the
 * connection, are answered, and the gap after them has passed.
 */
export async function showing(state: RunState | null) {
  const served = await opened();
  await served.good(0, snapshotOf(state));
  await pass(REREAD_GAP_MS);
  await served.send(PING);
  await served.good(1, snapshotOf(state));
  await pass(REREAD_GAP_MS);
  expect(served.readings).toHaveLength(2);
  return served;
}

/** The page after a first reading that did not come, and after the gap; the stream is silent. */
export async function failing() {
  const served = await opened();
  await served.fail(0);
  await pass(REREAD_GAP_MS);
  expect(served.readings).toHaveLength(1);
  return served;
}

/** "Try again", which must be on the page. */
export function retry(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('button[data-probe=snapshot-reread]');
  if (button === null) {
    throw new Error('"Try again" is not on the page.');
  }
  return button;
}

/** The page's heading, or null. */
export function heading(): HTMLElement | null {
  return document.querySelector<HTMLElement>('h1');
}

/** Puts the focus on a button and presses it, as a click or a key does. */
export async function press(button = retry()): Promise<void> {
  button.focus();
  button.click();
  await pass(0);
}
