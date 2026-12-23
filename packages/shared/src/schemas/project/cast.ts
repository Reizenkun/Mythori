import { z } from 'zod';

const gender = z.enum(['m', 'f', 'unknown']);
const line = z.number().int();
const LINE_MEANING = 'The number of the line that shows it; 0 with "unknown"';

/**
 * What the model answers on reading what a game says of its characters. A character answered
 * outside the shape ("other", a null line) reads as unknown, which costs nothing: refused, it
 * took the whole batch with it.
 */
export const castOutput = z.object({
  characters: z.array(
    z.object({
      id: z.string(),
      gender: gender.catch('unknown'),
      line: line.catch(0).describe(LINE_MEANING),
    }),
  ),
});

/** The answer as a prompt shows it: without the values an unreadable field falls back to. */
export const castShape = z.object({
  characters: z.array(z.object({ id: z.string(), gender, line: line.describe(LINE_MEANING) })),
});
