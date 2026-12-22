// Takes a service's key out of a text that came of a failed request: a service may repeat the key
// in its answer, and an error of fetch may quote the header it could not send. A cut text holds a
// piece of the key, so pieces are looked for, not the whole. A service or a language's library may
// also have written the key with escapes (JSON, an address), so the text is read a second time
// with its escapes undone. They are undone once and HTML entities not at all: of a key written with
// entities, or escaped twice (a JSON error kept as a string inside another JSON), only the
// stretches of 8 or more characters between the escapes are found, while a key of letters, digits,
// `-` and `_` is written the same under all of them.

/** What stands in a text in place of the key. */
export const KEY_MARK = '[key]';

/** The shortest piece of a key taken out: a shorter one is found in ordinary words by chance. */
export const KEY_PIECE_MIN_CHARACTERS = 8;

const PERCENT_DIGITS = 2;
const UNICODE_DIGITS = 4;
const HEX_DIGITS = '0123456789abcdefABCDEF';

/** A text as it is read, and where in the original each character of it begins. */
interface Reading {
  text: string;
  /** The place past the last character is the original's end. */
  startOf(index: number): number;
}

const modelPieces = new WeakMap<object, ReadonlySet<string>>();

/** The text with every piece of the key taken out. A key under 8 characters, empty, null or undefined changes nothing. */
export function withoutKey(text: string, key: string | null | undefined): string {
  return withoutPieces(text, piecesOf(key));
}

/** Remembers the key a model sends, for the words of its failed calls (provider-factory.ts). No key, or one under 8 characters: nothing is kept. */
export function rememberKey(model: object, key: string | null | undefined): void {
  const pieces = piecesOf(key);
  if (pieces.size > 0) modelPieces.set(model, pieces);
}

/** The text without the key remembered for the model; as it is for a model not remembered, or a value that is no object. */
export function withoutKeyOf(model: unknown, text: string): string {
  const pieces = model && typeof model === 'object' ? modelPieces.get(model) : undefined;
  return pieces === undefined ? text : withoutPieces(text, pieces);
}

/** Every stretch of the key of the least length; none for a shorter key. */
function piecesOf(key: string | null | undefined): ReadonlySet<string> {
  const pieces = new Set<string>();
  if (!key) return pieces;
  for (let end = KEY_PIECE_MIN_CHARACTERS; end <= key.length; end++) {
    pieces.add(key.slice(end - KEY_PIECE_MIN_CHARACTERS, end));
  }
  return pieces;
}

function withoutPieces(text: string, pieces: ReadonlySet<string>): string {
  if (pieces.size === 0) return text;
  const marks = new Uint8Array(text.length);
  markPieces({ text, startOf: (index) => index }, pieces, marks);
  const mayHoldEscapes = text.includes('%') || text.includes('\\');
  if (mayHoldEscapes) markPieces(unescaped(text), pieces, marks);
  return withMarksReplaced(text, marks);
}

/** Marks with 1 each character of the original that a piece of the key was read from. */
function markPieces(reading: Reading, pieces: ReadonlySet<string>, marks: Uint8Array): void {
  for (let end = KEY_PIECE_MIN_CHARACTERS; end <= reading.text.length; end++) {
    const start = end - KEY_PIECE_MIN_CHARACTERS;
    if (pieces.has(reading.text.slice(start, end))) {
      marks.fill(1, reading.startOf(start), reading.startOf(end));
    }
  }
}

/** Each run of marked characters becomes one mark of the key: pieces that touch or overlap are one run. */
function withMarksReplaced(text: string, marks: Uint8Array): string {
  let cleaned = '';
  let kept = 0;
  for (let start = marks.indexOf(1); start !== -1; start = marks.indexOf(1, kept)) {
    cleaned += text.slice(kept, start) + KEY_MARK;
    const end = marks.indexOf(0, start);
    kept = end === -1 ? text.length : end;
  }
  return cleaned + text.slice(kept);
}

/** The text with its escapes undone: percent codes, `\u` codes, and a backslash before any other character. */
function unescaped(text: string): Reading {
  const characters: string[] = [];
  const starts: number[] = [];
  let at = 0;
  while (at < text.length) {
    const first = text.charAt(at);
    const isEscape = first === '%' || first === '\\';
    const written = isEscape ? escapeAt(text, at) : null;
    characters.push(written?.character ?? first);
    starts.push(at);
    at += written?.length ?? 1;
  }
  return { text: characters.join(''), startOf: (index) => starts[index] ?? text.length };
}

/** The character the escape at a place of the text stands for, and how many characters write it; null for a sign that begins no escape. */
function escapeAt(text: string, at: number): { character: string; length: number } | null {
  if (text.charAt(at) === '%') {
    const character = characterOfCode(text.slice(at + 1, at + 1 + PERCENT_DIGITS), PERCENT_DIGITS);
    return character === null ? null : { character, length: 1 + PERCENT_DIGITS };
  }
  const escaped = text.charAt(at + 1);
  if (escaped === '') return null;
  if (escaped === 'u') {
    const character = characterOfCode(text.slice(at + 2, at + 2 + UNICODE_DIGITS), UNICODE_DIGITS);
    if (character !== null) return { character, length: 2 + UNICODE_DIGITS };
  }
  return { character: escaped, length: 2 };
}

/** The character of a hexadecimal code of so many digits; null for a text that is no such code. */
function characterOfCode(code: string, digits: number): string | null {
  const isCode = code.length === digits && [...code].every((digit) => HEX_DIGITS.includes(digit));
  return isCode ? String.fromCharCode(Number.parseInt(code, 16)) : null;
}
