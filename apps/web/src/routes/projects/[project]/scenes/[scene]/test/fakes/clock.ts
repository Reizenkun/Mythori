import { flushSync } from 'svelte';
import { vi } from 'vitest';

/** Moves the faked clock, lets every promise reaction run and brings the page up to the state. */
export async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  flushSync();
}
