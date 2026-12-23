import { z } from 'zod';
import { FACTS_PATH } from './facts-api.ts';

// What the page of the questions about a game's facts and the data module agree on. A decision is
// one such question, kept with the lines it is about until the facts answer it.

const count = z.number().int().nonnegative();

/**
 * POST: goes through the facts of a project and its lines, and opens a decision for each thing the
 * lines need that the facts lack. The answer comes when the check is over.
 */
export const FACTS_CHECK_PATH = `${FACTS_PATH}/check` as const;

/** 409: the facts or the languages changed while they were checked, and nothing was written. */
export const FACTS_CHANGED = 'facts.changed';

export const checkAnswer = z.object({
  opened: count,
  /** Those that were open and are asked no more. */
  settled: count,
  /** All that are open since. */
  open: count,
});
