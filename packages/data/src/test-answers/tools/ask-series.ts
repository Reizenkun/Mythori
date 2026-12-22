import type { Asked, SeriesAsk } from '../types/answers.ts';

// An ask is due every 50 ms, whether or not the asks before it have answered.
export const ASK_EVERY_MS = 50;
// The asks before the baseline, not kept: they open a connection before anything is measured.
export const WARM_UP_ASKS = 10;
// More asks out at once fail the series.
export const MOST_ASKS_OUT = 100;

/**
 * Resolves after ms. On the signal's abort it clears its timer and rejects with the signal's
 * reason, at once when the signal has already aborted: the runner tells an abort by that value.
 */
export function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The warm-up: asks one after another, not kept, each raced against the deadline and the test's
 * end. Each race's timer and listener go with it, whatever ends it. A passed deadline ends it with
 * late(out).
 */
export async function warmUp(
  ask: (signal: AbortSignal) => Promise<unknown>,
  deadline: number,
  signal: AbortSignal,
  late: (out: number) => string,
): Promise<void> {
  for (let each = 0; each < WARM_UP_ASKS; each += 1) {
    signal.throwIfAborted();
    if (performance.now() >= deadline) {
      throw new Error(late(0));
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort = (): void => {};
    const cut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(late(1))), Math.ceil(deadline - performance.now()));
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await Promise.race([ask(signal), cut]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }
}

/** One sleep at a time, with one timer. */
interface Sleeper {
  until(moment: number): Promise<void>;
  // Ends the current sleep at once; does nothing between sleeps.
  wake(): void;
  // Clears the timer of a sleep nobody waits for any more.
  clear(): void;
}

function sleeper(): Sleeper {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake = (): void => {};
  return {
    until: async (moment) => {
      await new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimeout(resolve, Math.ceil(moment - performance.now()));
      });
      clearTimeout(timer);
    },
    wake: () => wake(),
    clear: () => clearTimeout(timer),
  };
}

/** What has come of a series' asks so far. */
interface Came<T> {
  asked: Asked<T>[];
  out: number;
  // The first ask that failed.
  failure: { error: unknown } | undefined;
}

/** Sends the ask due then, and keeps what comes of it. A failure or the last answer out wakes. */
function send<T>(series: SeriesAsk<T>, due: number, came: Came<T>, wake: () => void): void {
  came.out += 1;
  const sentAt = performance.now();
  void series.ask(series.signal).then(
    (value) => {
      came.out -= 1;
      const end = performance.now();
      came.asked.push({ due, ms: Math.max(0, end - due), sentMs: end - sentAt, value });
      if (came.out === 0) {
        wake();
      }
    },
    (error: unknown) => {
      came.out -= 1;
      came.failure ??= { error };
      wake();
    },
  );
}

/**
 * A series of asks: ask number k is due at the series' start and k times ASK_EVERY_MS, sent
 * whether or not the asks before it have answered. Before each sending: the signal or a failed ask
 * ends the series with its reason; a passed deadline, with late(out); isOver stops the sending;
 * MOST_ASKS_OUT asks out fail it. Then it waits for the asks still out, up to the deadline: an
 * answer that came after it fails the series too. An ask still out when the series ends has its
 * handlers already: what it does later is dropped.
 */
export async function askSeries<T>(more: SeriesAsk<T>): Promise<Asked<T>[]> {
  // Read once: what the caller does with its object during the series changes nothing.
  const series = { ...more };
  const { deadline, signal } = series;
  const came: Came<T> = { asked: [], out: 0, failure: undefined };
  const sleep = sleeper();
  let sent = 0;
  signal.addEventListener('abort', sleep.wake, { once: true });
  const stopped = (): void => {
    signal.throwIfAborted();
    if (came.failure !== undefined) {
      throw came.failure.error;
    }
  };
  const late = (): void => {
    if (performance.now() >= deadline) {
      throw new Error(series.late(came.out));
    }
  };
  const start = performance.now();
  try {
    for (;;) {
      const due = start + sent * ASK_EVERY_MS;
      stopped();
      late();
      if (series.isOver(sent, due)) {
        break;
      }
      if (came.out >= MOST_ASKS_OUT) {
        throw new Error(`more than ${MOST_ASKS_OUT} answers would have been out at once`);
      }
      // A timer can wake up to a millisecond early: the checks run again until the moment is due.
      if (performance.now() < due) {
        await sleep.until(Math.min(due, deadline));
        continue;
      }
      sent += 1;
      send(series, due, came, sleep.wake);
    }
    while (came.out > 0) {
      stopped();
      late();
      await sleep.until(deadline);
    }
    // The last answer may have been a failure.
    stopped();
    // Or it came after the deadline, before the deadline's timer ran. The answers' own times are
    // read, not the clock: a series whose answers all came in time may get here late.
    const overdue = came.asked.filter((each) => each.due + each.ms >= deadline).length;
    if (overdue > 0) {
      throw new Error(series.late(overdue));
    }
    return came.asked;
  } finally {
    sleep.clear();
    signal.removeEventListener('abort', sleep.wake);
  }
}
