import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';

const REPLACEMENT = '\uFFFD';

// What a viewer of the journal may show as the end of a line, besides a carriage return with a
// line feed, which is one break.
const LINE_BREAKS = ['\n', '\r', '\u000B', '\u000C', '\u0085', '\u2028', '\u2029'];

/**
 * The first and the last code of each run of characters no record holds, line breaks aside:
 * control characters but the tab, which a console obeys, and the marks that turn the direction
 * of a text, which can draw an indented line flush left.
 */
const NEVER_WRITTEN: readonly (readonly [number, number])[] = [
  [0x0000, 0x0008],
  [0x000e, 0x001f],
  [0x007f, 0x009f],
  [0x061c, 0x061c],
  [0x200e, 0x200f],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
];

/**
 * A text of any origin as the body of one journal record. Its line breaks, whatever system they
 * come from, become `\n`; those at the end are gone, and a line after the first is indented, so
 * that none of them reads as a record of its own. Control characters but the tab, the marks that
 * turn a text's direction and a surrogate without its pair become U+FFFD. The text is not cut: a
 * caller whose text may be of any length cuts it first.
 */
export function recordBody(text: string): string {
  let body = '';
  // The breaks since the last other character: written only when another one comes.
  let breaks = 0;
  for (const char of text.replaceAll('\r\n', '\n').toWellFormed()) {
    if (LINE_BREAKS.includes(char)) {
      breaks += 1;
      continue;
    }
    body += '\n  '.repeat(breaks);
    breaks = 0;
    body += isNeverWritten(char) ? REPLACEMENT : char;
  }
  return body;
}

/** A sink that writes each fault it is told as one record of the backend. */
export function faultJournal(journal: JournalWrite): (fault: { message: string }) => void {
  return ({ message }) => {
    journal(`backend: ${recordBody(message)}\n`);
  };
}

function isNeverWritten(char: string): boolean {
  const code = char.charCodeAt(0);
  return NEVER_WRITTEN.some(([first, last]) => code >= first && code <= last);
}
