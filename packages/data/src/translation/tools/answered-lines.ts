import { translationText } from '@mythori/shared/schemas/project/projects.ts';
import type { AnsweredLines, AskedLine, TranslatedItem } from '../types/translation.ts';

/**
 * Sets the model's answer against the lines it was asked for. The last text of a number is taken,
 * as the model gave it; a number nobody asked for is passed over. A text the program cannot keep
 * leaves its line missed.
 */
export function answeredLines(
  asked: readonly AskedLine[],
  items: readonly TranslatedItem[],
): AnsweredLines {
  const textOfNumber = new Map(items.map(({ n, text }) => [n, text]));
  const answered: AnsweredLines = { texts: [], missed: [] };
  for (const line of asked) {
    const read = translationText.safeParse(textOfNumber.get(line.n));
    if (read.success) {
      answered.texts.push({ line, text: read.data });
    } else {
      answered.missed.push(line);
    }
  }
  return answered;
}
