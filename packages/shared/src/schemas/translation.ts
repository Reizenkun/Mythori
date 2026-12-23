import { z } from 'zod';

/**
 * A field an answer may leave out, also when the model writes null there, as
 * one that reads the answer's shape in its prompt may: one such null turned
 * down a whole chunk. The model is still shown the field's own shape.
 */
export const nullAsLeftOut = <T extends z.ZodType>(field: T) =>
  z.preprocess((value) => (value === null ? undefined : value), field);

// What the translator model returns for one chunk. Lines are numbered 1..N
// inside the chunk; the server maps the numbers back to line identities.
export const translatedItem = z.object({
  n: z.number().int().positive(),
  text: z.string(),
  /** Words of its source a prompt may ask to copy before the translation, to keep a model on its row. */
  from: nullAsLeftOut(z.string().optional()),
  mergeWithNext: nullAsLeftOut(z.boolean().optional()),
  note: nullAsLeftOut(z.string().optional()),
});

export const translationChunkOutput = z.object({
  items: z.array(translatedItem),
});
export type TranslationChunkOutput = z.infer<typeof translationChunkOutput>;

/**
 * The answer as a prompt shows it: what every chunk is asked for. The words of the source or a
 * note are asked for in that request's own words and read by translationChunkOutput.
 */
export const translationChunkShape = z.object({
  items: z.array(translatedItem.pick({ n: true, text: true, mergeWithNext: true })),
});
