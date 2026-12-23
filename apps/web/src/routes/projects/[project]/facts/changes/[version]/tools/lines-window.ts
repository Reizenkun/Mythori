/** How many lines the page shows at a time. */
export const LINES_SHOWN = 200;

/**
 * The place of the first line to show, as the page's address names it: the beginning when it names
 * none, or no place at all. Every window begins at a whole number of windows.
 */
export function windowStart(named: string | null): number {
  const place = Number(named ?? 0);
  return Number.isSafeInteger(place) && place > 0
    ? Math.floor(place / LINES_SHOWN) * LINES_SHOWN
    : 0;
}
