import type { ApiAnswer } from '../../../lib/types/api.ts';
import type { QuietReading } from '../types/quiet-reading.ts';

/**
 * One reading is out at a time. An answer older than the page is dropped and the reading sent
 * again, so `take` gets only the answer of a reading that nothing overtook. `read` never rejects.
 */
export function createQuietReading<T>(
  read: () => Promise<ApiAnswer<T>>,
  take: (answer: ApiAnswer<T>) => void,
): QuietReading {
  let isOut = false;
  // The page changed, or another reading was asked for, after the one that is out was sent.
  let isOld = false;
  let isStopped = false;
  let waiting: (() => void)[] = [];

  async function run(): Promise<void> {
    isOut = true;
    let answer = await read();
    while (isOld && !isStopped) {
      isOld = false;
      answer = await read();
    }
    if (isStopped) {
      return;
    }
    isOut = false;
    // Set apart before take: an ask() made from inside it waits for a reading of its own.
    const served = waiting;
    waiting = [];
    take(answer);
    letGo(served);
  }

  return {
    ask: () => {
      if (isStopped) {
        return Promise.resolve();
      }
      const { promise, resolve } = Promise.withResolvers<void>();
      waiting.push(resolve);
      if (isOut) {
        isOld = true;
      } else {
        void run();
      }
      return promise;
    },
    changed: () => {
      if (isOut) {
        isOld = true;
      }
    },
    stop: () => {
      isStopped = true;
      letGo(waiting);
      waiting = [];
    },
  };
}

function letGo(waiting: readonly (() => void)[]): void {
  for (const resolve of waiting) {
    resolve();
  }
}
