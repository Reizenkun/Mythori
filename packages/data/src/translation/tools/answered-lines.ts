import { translationText } from '@mythori/shared/schemas/project/projects.ts';
import type { AnsweredLines, AskedLine, TranslatedItem } from '../types/translation.ts';

/**
 * Sets the model's answer against the lines it was asked for. A text is taken as the model gave
 * it; a number nobody asked for is passed over. A text the program cannot keep leaves its line
 * missed, and so does a slip of the numbers: every line from it on.
 */
export function answeredLines(
  asked: readonly AskedLine[],
  items: readonly TranslatedItem[],
): AnsweredLines {
  const numbers = new Set(asked.map(({ n }) => n));
  const itemsAsked = items.filter(({ n }) => numbers.has(n));
  const slip = firstSlip(itemsAsked);
  const textOfNumber = new Map(itemsAsked.map(({ n, text }) => [n, text]));
  const answered: AnsweredLines = { texts: [], missed: [] };
  for (const line of asked) {
    const read = translationText.safeParse(textOfNumber.get(line.n));
    if (line.n < slip && read.success) {
      answered.texts.push({ line, text: read.data });
    } else {
      answered.missed.push(line);
    }
  }
  return answered;
}

/**
 * The smallest number the answer gives two different texts; Infinity when there is none. One of
 * the two is most likely the text of the next line, and then each text after it stands a number
 * too early. The same text given again moves nothing.
 */
export function firstSlip(items: readonly Pick<TranslatedItem, 'n' | 'text'>[]): number {
  const textOfNumber = new Map<number, string>();
  let slip = Number.POSITIVE_INFINITY;
  for (const { n, text } of items) {
    const earlier = textOfNumber.get(n) ?? text;
    if (earlier !== text) {
      slip = Math.min(slip, n);
    }
    textOfNumber.set(n, text);
  }
  return slip;
}
