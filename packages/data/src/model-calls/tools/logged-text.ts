/** Ends a text of the log that was cut. */
export const CUT_MARK = '... (cut)';

/**
 * A text as the log keeps it: at most the given number of characters, the mark of a cut included,
 * with no null character and no lone half of a surrogate pair.
 */
export function loggedText(text: string, maxCharacters: number): string {
  // The cut comes first: it can leave half of a pair at its end. A text column of PostgreSQL
  // keeps no null character, and a lone half has no UTF-8 form.
  return cutTo(text, maxCharacters).replaceAll('\u0000', '\uFFFD').toWellFormed();
}

function cutTo(text: string, maxCharacters: number): string {
  if (text.length <= maxCharacters) {
    return text;
  }
  if (maxCharacters < CUT_MARK.length) {
    return text.slice(0, maxCharacters);
  }
  return `${text.slice(0, maxCharacters - CUT_MARK.length)}${CUT_MARK}`;
}
