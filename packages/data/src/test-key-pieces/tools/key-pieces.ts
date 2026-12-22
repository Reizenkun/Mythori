// Looks for a service's key, or a piece of one, in anything a test got back. It reads by code of
// its own and not the product's, so a fault of the product's reading does not hide itself here.

const PIECE_CHARACTERS = 8;
const DEEPEST_LEVEL = 20;

// What these hold is in no property of theirs: read as plain objects they would seem empty.
const UNREADABLE = [Headers, Request, Response, URL, ArrayBuffer];

/** Every stretch of 8 characters of the key. Throws for a shorter key, in which no piece could be found. */
export function piecesOf(key: string): string[] {
  if (key.length < PIECE_CHARACTERS) {
    throw new Error(`a key of ${key.length} characters has no piece of ${PIECE_CHARACTERS}`);
  }
  const starts = Array.from({ length: key.length - PIECE_CHARACTERS + 1 }, (_, start) => start);
  return starts.map((start) => key.slice(start, start + PIECE_CHARACTERS));
}

/**
 * The strings a value holds, at any level: the names and the values of its own properties, those
 * under a symbol and the non-enumerable ones too (an error's message, stack and cause), and the
 * entries of arrays, maps and sets. A value met before is not read again. Throws on what it cannot
 * read: more than 20 levels, a Headers, a Request, a Response, a URL, an ArrayBuffer or a view of one.
 */
export function everyStringOf(value: unknown): string[] {
  const strings: string[] = [];
  collect(value, 0, { strings, met: new Set() });
  return strings;
}

export function holdsPieceOf(value: unknown, key: string): boolean {
  const pieces = piecesOf(key);
  return everyStringOf(value).some((text) => pieces.some((piece) => text.includes(piece)));
}

interface Found {
  strings: string[];
  met: Set<object>;
}

function collect(value: unknown, level: number, found: Found): void {
  if (typeof value === 'string') {
    found.strings.push(value);
    return;
  }
  const isReadable = (typeof value === 'object' && value !== null) || typeof value === 'function';
  if (!isReadable || found.met.has(value)) {
    return;
  }
  if (level > DEEPEST_LEVEL) {
    throw new Error(`the value nests deeper than ${DEEPEST_LEVEL} levels`);
  }
  const isUnreadable =
    ArrayBuffer.isView(value) || UNREADABLE.some((kind) => value instanceof kind);
  if (isUnreadable) {
    throw new Error(`the strings of a ${value.constructor.name} cannot be read`);
  }
  found.met.add(value);
  for (const inner of innerValuesOf(value)) {
    collect(inner, level + 1, found);
  }
}

function innerValuesOf(value: object): unknown[] {
  const names = Reflect.ownKeys(value);
  const inner: unknown[] = names.filter((name) => typeof name === 'string');
  inner.push(...names.map((name) => Reflect.get(value, name) as unknown));
  if (value instanceof Map) {
    inner.push(...value.keys(), ...value.values());
  }
  if (value instanceof Set) {
    inner.push(...value);
  }
  return inner;
}
