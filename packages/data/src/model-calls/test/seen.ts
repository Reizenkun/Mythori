import { setTimeout as delay } from 'node:timers/promises';

/** How often a wait looks. */
const LOOK_EVERY_MS = 20;

/**
 * Looks every LOOK_EVERY_MS by the real clock until the look passes, for limitMs at most; then
 * throws the look's own failure. For a test that fakes the interval: vi.waitFor would move the
 * faked timers on at every look, and the beat of a trial with them.
 */
export async function seen(look: () => void | Promise<void>, limitMs: number): Promise<void> {
  const endsAt = performance.now() + limitMs;
  for (;;) {
    try {
      await look();
      return;
    } catch (error) {
      if (performance.now() >= endsAt) {
        throw error;
      }
    }
    await delay(LOOK_EVERY_MS);
  }
}
