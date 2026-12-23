import type { Rereader } from '../../types/events.ts';

/** The least time between the starts of two readings. */
export const REREAD_GAP_MS = 250;

/** Runs `read` for whoever asks, one at a time. `read` must not reject. */
export function createRereader(read: () => Promise<void>): Rereader {
  // What each ask's promise resolves by: the asks no reading has started for yet, and those the
  // reading that is out serves.
  const waiting: (() => void)[] = [];
  const served: (() => void)[] = [];
  let isReading = false;
  let gap: ReturnType<typeof setTimeout> | null = null;
  let isStopped = false;

  function readIfWanted(): void {
    if (waiting.length > 0 && !isReading && gap === null) {
      readOnce();
    }
  }

  async function readOnce(): Promise<void> {
    served.push(...waiting.splice(0));
    isReading = true;
    gap = setTimeout(() => {
      gap = null;
      readIfWanted();
    }, REREAD_GAP_MS);
    await read();
    isReading = false;
    resolveAll(served);
    // Nothing waits after stop(): it emptied the list, and no ask joins it.
    readIfWanted();
  }

  return {
    ask: () => {
      if (isStopped) {
        return Promise.resolve();
      }
      const { promise, resolve } = Promise.withResolvers<void>();
      waiting.push(resolve);
      readIfWanted();
      return promise;
    },
    stop: () => {
      isStopped = true;
      if (gap !== null) {
        clearTimeout(gap);
        gap = null;
      }
      resolveAll(served);
      resolveAll(waiting);
    },
  };
}

function resolveAll(asks: (() => void)[]): void {
  for (const resolve of asks.splice(0)) {
    resolve();
  }
}
