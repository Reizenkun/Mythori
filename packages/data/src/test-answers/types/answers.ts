/**
 * One answer, by performance.now(): when its ask was due; ms, from the due moment to the end of
 * its body, which the guards judge; and sentMs, from its sending to the end of its body. ms also
 * holds the wait of the timer that sent the ask: on Windows a timer fires on a tick of about
 * 15.6 ms. sentMs is the route's answer alone. value is what the ask gave.
 */
export interface Asked<T = void> {
  due: number;
  ms: number;
  sentMs: number;
  value: T;
}

/** What a series of asks is given. */
export interface SeriesAsk<T = void> {
  // One ask, resolved at the end of its answer's body. It is given the series' signal.
  ask: (signal: AbortSignal) => Promise<T>;
  // Absolute, by performance.now().
  deadline: number;
  // The test's: it aborts when the test ends.
  signal: AbortSignal;
  // Asked before each sending.
  isOver(sent: number, nextDue: number): boolean;
  // The reason when the deadline passes.
  late(out: number): string;
}

/** What the works of the kind have done, and the two moments of the window, by performance.now(). */
export interface Works {
  begun: number;
  ended: number;
  underWay: number;
  mostUnderWay: number;
  // Set when the works begun reach the count that goes on at once.
  windowStart: number | undefined;
  // Set when fewer jobs than that count are left to end: from then on no job is left to claim.
  windowEnd: number | undefined;
}
