// A reading of a service's or a model's text must take time in proportion to
// its length. The patterns these tests guard took 4 to 9 seconds on their
// hostile inputs; a linear reading takes a few milliseconds, so the limit
// leaves room for a slow machine and still tells the two apart.
export const HOSTILE_LIMIT_MS = 1000;

// A test asserts that at least N ms passed only between a first reading taken
// no later than the one the product counts from and a last one taken no
// earlier than the product's end. Where work lies between the product's start
// and the test's first reading, that reading moves to the product's point of
// decision. Where a Node timer makes the wait and the product does not read
// its clock again, both readings are of the timer's clock, performance.now(),
// and the bound is N less this: a timer can fire a little early by it, and the
// earliest of 600 timers of 50 ms came out 49.2 ms. No allowance covers a
// reading by Date.now(): the wall clock can be set back during the wait.
export const EARLY_TIMER_MS = 5;

/** How long `read` takes, in milliseconds. */
export function elapsedMs(read: () => unknown): number {
  const start = performance.now();
  read();
  return performance.now() - start;
}
