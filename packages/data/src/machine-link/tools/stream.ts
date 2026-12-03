import { MACHINE_PING_MS } from '@mythori/shared/contract/machine-link.ts';

/** Waits for the time of the next ping or for the abort, whichever comes first. */
async function untilNextPing(signal: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const onAbort = (): void => {
    resolve();
  };
  const timer = setTimeout(() => {
    resolve();
  }, MACHINE_PING_MS);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    await promise;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * The time of each ping on the machine's stream: the first at once, so that the response goes
 * out without waiting, then one every MACHINE_PING_MS until the abort.
 */
export async function* pingFrames(signal: AbortSignal): AsyncGenerator<number> {
  while (!signal.aborted) {
    yield Date.now();
    // A listener added after the abort is never called, so the wait would last a whole period.
    if (signal.aborted) {
      return;
    }
    await untilNextPing(signal);
  }
}
