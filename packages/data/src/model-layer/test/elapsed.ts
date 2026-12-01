// A reading of a service's or a model's text must take time in proportion to
// its length. The patterns these tests guard took 4 to 9 seconds on their
// hostile inputs; a linear reading takes a few milliseconds, so the limit
// leaves room for a slow machine and still tells the two apart.
export const HOSTILE_LIMIT_MS = 1000;

/** How long `read` takes, in milliseconds. */
export function elapsedMs(read: () => unknown): number {
  const start = performance.now();
  read();
  return performance.now() - start;
}
