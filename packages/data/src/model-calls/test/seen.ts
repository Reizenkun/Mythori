import { setTimeout as delay } from 'node:timers/promises';

/** How often a wait looks. */
const LOOK_EVERY_MS = 20;

/**
 * Looks every LOOK_EVERY_MS by the real clock until the look passes, and gives what it gave; after
 * limitMs throws the look's own failure. For a test that fakes the interval: vi.waitFor would move
 * the faked timers on at every look, and the beat of a trial with them.
 */
export async function seen<T>(look: () => T | Promise<T>, limitMs: number): Promise<T> {
  const endsAt = performance.now() + limitMs;
  for (;;) {
    try {
      return await look();
    } catch (error) {
      if (performance.now() >= endsAt) {
        throw error;
      }
    }
    await delay(LOOK_EVERY_MS);
  }
}
