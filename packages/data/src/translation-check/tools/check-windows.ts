/** The most lines of a scene one request asks a model to check. */
export const CHECK_LINES = 130;
/** The most lines one request asks a model to write anew, or to hold against their notes. */
export const FIX_LINES = 40;

/**
 * How many lines of a scene of so many each request checks: equal shares, so that no request is
 * left with a few lines that nothing around them explains.
 */
export function windowSize(lines: number): number {
  return evenShare(lines, CHECK_LINES);
}

/** The items in their order, in as few parts of at most `size` as hold them, none much shorter. */
export function evenParts<T>(items: readonly T[], size: number): T[][] {
  const share = evenShare(items.length, size);
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * share, (index + 1) * share),
  );
}

const evenShare = (count: number, most: number) =>
  Math.ceil(count / Math.max(1, Math.ceil(count / most)));
