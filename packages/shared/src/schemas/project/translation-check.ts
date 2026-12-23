import { z } from 'zod';
import { nullAsLeftOut } from '../translation.ts';
import { storableText } from './projects.ts';

// What the models answer when they check a translation. Their words and shapes were measured on
// real models together with the prompts that ask for them: they change by a new measurement.

/** What is wrong with a line: it is at odds with a fact of the game, with the original, or with the language. */
export const checkMarkKind = z.enum(['fact', 'meaning', 'language']);

/** The most code points kept of what is wrong with a line, and of the hint how to put it right. */
export const CHECK_NOTE_LIMIT = 1000;

const line = z.number().int();

/** The marks a model leaves on the lines it compared with the original, as a prompt shows them. */
export const checkShape = z.object({
  issues: z.array(
    z.object({ n: line, kind: checkMarkKind, problem: z.string(), hint: z.string() }),
  ),
  needsEditor: z.boolean(),
  why: z.string(),
});

/**
 * The same answer as it is read. The marks are kept as they are given, so an answer that holds a
 * text the database refuses is not read; what the program does not keep may be left out.
 */
export const checkOutput = z.object({
  issues: z.array(
    z.object({ n: line, kind: checkMarkKind, problem: storableText, hint: storableText }),
  ),
  needsEditor: nullAsLeftOut(z.boolean().optional()),
  why: nullAsLeftOut(z.string().optional()),
});

/** The lines a model wrote anew. Each text is judged by itself: a bad one costs its line alone. */
export const itemsOutput = z.object({ items: z.array(z.object({ n: line, text: z.string() })) });

/** Whether each line written anew does what its notes ask. */
export const verifyOutput = z.object({ results: z.array(z.object({ n: line, met: z.boolean() })) });

/**
 * What became of a line that is at odds with a fact: the junior model's text or the strong one's
 * was written; it was left as it is, since neither did; it is a human's, and no model's text
 * replaces it; or it changed while the models worked.
 */
export const fixOutcome = z.enum(['junior', 'strong', 'left', 'human_line', 'outdated']);
