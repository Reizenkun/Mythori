import { describe, expect, test } from 'vitest';
import { faultJournal, recordBody } from '../../src/tools/journal-text.ts';

const OTHER_BREAKS = ['\u000B', '\u000C', '\u0085', '\u2028', '\u2029'];
const CONTROLS = ['\u0000', '\u0007', '\b', '\u001F', '\u007F', '\u0080', '\u009B', '\u009F'];
// The marks that turn the direction of a text, every one but U+200F, which has a row of its own.
const DIRECTION_MARKS = [
  '\u061C',
  '\u200E',
  '\u202A',
  '\u202B',
  '\u202C',
  '\u202D',
  '\u202E',
  '\u2066',
  '\u2067',
  '\u2068',
  '\u2069',
];
const ZERO_WIDTH = ['\u200B', '\u200C', '\u200D', '\uFEFF'];

// Such a character is not seen in a test's name: the name says its code.
function named(chars: string[]): { name: string; char: string }[] {
  return chars.map((char) => {
    const code = char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
    return { name: `U+${code}`, char };
  });
}

describe('recordBody: line breaks', () => {
  test.each([
    { name: 'no line break', text: 'a', body: 'a' },
    { name: 'a line feed', text: 'a\nb', body: 'a\n  b' },
    { name: 'a carriage return with a line feed', text: 'a\r\nb', body: 'a\n  b' },
    { name: 'a carriage return alone', text: 'a\rb', body: 'a\n  b' },
    { name: 'line feeds at the end', text: 'a\n\n', body: 'a' },
    { name: 'pairs at the end', text: 'a\r\n\r\n', body: 'a' },
    { name: 'nothing but a line break', text: '\n', body: '' },
    { name: 'an empty line inside', text: 'a\n\nb', body: 'a\n  \n  b' },
    { name: 'no text at all', text: '', body: '' },
  ])('$name', ({ text, body }) => {
    expect(recordBody(text)).toBe(body);
  });

  test.each(named(OTHER_BREAKS))('$name is a line break', ({ char }) => {
    expect(recordBody(`a${char}b`)).toBe('a\n  b');
  });

  test('a mix of them at the end is dropped whole', () => {
    expect(recordBody(`a\r\n${OTHER_BREAKS.join('')}\r\n\r`)).toBe('a');
  });
});

describe('recordBody: characters a journal cannot show', () => {
  test.each(named(CONTROLS))('$name is replaced, a tab and a no-break space are kept', (row) => {
    expect(recordBody(`a\t${row.char}\u00A0b`)).toBe('a\t\uFFFD\u00A0b');
  });

  test('an escape sequence loses its escape and stays as text', () => {
    expect(recordBody('a\u001B[2Jb')).toBe('a\uFFFD[2Jb');
  });

  // Drawn from right to left, the line would stand flush left, like a record of its own.
  test('a mark that would turn an indented line around is replaced', () => {
    expect(recordBody('x\n\u200Fbackend: stop asked')).toBe('x\n  \uFFFDbackend: stop asked');
  });

  test.each(named(DIRECTION_MARKS))('$name is replaced', ({ char }) => {
    expect(recordBody(`a${char}b`)).toBe('a\uFFFDb');
  });

  test.each(named(ZERO_WIDTH))('$name, of no width, is kept', ({ char }) => {
    expect(recordBody(`a${char}b`)).toBe(`a${char}b`);
  });

  test('a surrogate without its pair is replaced, and a pair is kept', () => {
    expect(recordBody('a\uD83Db')).toBe('a\uFFFDb');
    expect(recordBody('a\uDE00b')).toBe('a\uFFFDb');
    expect(recordBody('a\uD83D\uDE00b')).toBe('a\uD83D\uDE00b');
  });
});

test('a fault is one record of the journal, whatever its message holds', () => {
  const journal: string[] = [];
  const onFault = faultJournal((text) => void journal.push(text));
  onFault({ message: 'no page was told:\nit broke' });
  expect(journal).toEqual(['backend: no page was told:\n  it broke\n']);
});
