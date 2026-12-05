import { posix } from 'node:path';
import type { ImportSpecifier } from '../types/imports.ts';

interface FoundSpecifier {
  specifier: string;
  index: number;
}

// The text is read as text, not parsed: a check needs only the specifiers, and a .svelte file
// holds its imports in a script block. A form inside a comment is read too.

// Whitespace and comments between two tokens, taken piece by piece: a run of whitespace whole,
// a block comment up to its own first '*/', a line comment up to its line's end. Where a piece
// could end sooner, a line of many '//' after a 'from' took seconds, tripling with each one more.
// A gap holds at most this many pieces, about a hundred comments in a row; unbounded, a file of
// comment lines that each end in 'from' was read again from every 'from' to its end.
const MAX_GAP_PIECES = 200;
const GAP_PIECE = String.raw`\s+(?!\s)|/\*(?:[^*]|\*(?!/))*\*/|//[^\r\n]*(?=[\r\n]|$)`;
const GAP = `(?:${GAP_PIECE}){0,${MAX_GAP_PIECES}}`;

// Group 1 is the quote and group 2 the specifier. A template literal is read as its text, its
// ${...} included; a path joined from parts is read up to its first piece.
const STRING = String.raw`(['"])([^'"\r\n]+)\1`;
const TEXT = String.raw`(['"\`])([^'"\`\r\n]+)\1`;
const IMPORT_META = String.raw`\bimport${GAP}\.${GAP}meta${GAP}\.${GAP}`;

const FROM_CLAUSE = formOf(String.raw`\bfrom${GAP}${STRING}`);
const BARE_IMPORT = formOf(String.raw`\bimport${GAP}${STRING}`);
const DYNAMIC_IMPORT = formOf(String.raw`\bimport${GAP}\(${GAP}${TEXT}`);
const REQUIRE_CALL = formOf(String.raw`\brequire(?:${GAP}\.${GAP}resolve)?${GAP}\(${GAP}${TEXT}`);
const META_RESOLVE = formOf(String.raw`${IMPORT_META}resolve${GAP}\(${GAP}${TEXT}`);
const FILE_URL = formOf(
  String.raw`\bnew${GAP}URL${GAP}\(${GAP}${TEXT}${GAP},${GAP}${IMPORT_META}url\b`,
);
const REFERENCE_PATH = formOf(String.raw`///\s*<reference\s+path\s*=\s*${STRING}`);
const REFERENCE_TYPES = formOf(String.raw`///\s*<reference\s+types\s*=\s*${STRING}`);

const SPECIFIER_FORMS = [
  FROM_CLAUSE,
  BARE_IMPORT,
  DYNAMIC_IMPORT,
  REQUIRE_CALL,
  META_RESOLVE,
  REFERENCE_TYPES,
];

// These read their path against the file, whatever it begins with: details/x.ts is ./details/x.ts.
const FILE_PATH_FORMS = [FILE_URL, REFERENCE_PATH];
const ROOTED_OR_RELATIVE = /^(?:\.{1,2}\/|\/|[a-zA-Z][a-zA-Z0-9+.-]*:)/;

// Vite's glob takes one path or a list of them. Group 1 is the '[' that opens a list.
const GLOB_OPEN = formOf(String.raw`${IMPORT_META}glob${GAP}\(${GAP}(\[)?`);
// One path with what stands around it, read from exactly where the last one ended, so that a
// ']' inside a path or a comment of the list ends nothing.
const GLOB_PATH = new RegExp(`${GAP}${TEXT}${GAP},?`, 'dy');

// A path of a glob list that leaves files out still names the folder it reaches into.
const LEFT_OUT_MARK = '!';

const RELATIVE_PREFIXES = ['./', '../'];

export function importSpecifiers(text: string): ImportSpecifier[] {
  const found: FoundSpecifier[] = [];
  for (const form of SPECIFIER_FORMS) {
    found.push(...specifiersOf(text, form));
  }
  for (const form of FILE_PATH_FORMS) {
    for (const written of specifiersOf(text, form)) {
      found.push({ specifier: againstFile(written.specifier), index: written.index });
    }
  }
  for (const call of text.matchAll(GLOB_OPEN)) {
    found.push(...globPaths(text, call));
  }
  found.sort((left, right) => left.index - right.index);
  return withLines(text, found);
}

export function resolveSpecifier(fromPath: string, specifier: string): string | undefined {
  const isRelative = RELATIVE_PREFIXES.some((prefix) => specifier.startsWith(prefix));
  if (!isRelative) {
    return undefined;
  }
  return posix.join(posix.dirname(fromPath), specifier);
}

// The 'd' flag gives each group its offset, so the line is the one the specifier begins on.
function formOf(source: string): RegExp {
  return new RegExp(source, 'dg');
}

function specifiersOf(text: string, form: RegExp): FoundSpecifier[] {
  const found: FoundSpecifier[] = [];
  for (const match of text.matchAll(form)) {
    const specifier = specifierAt(match);
    if (specifier !== undefined) {
      found.push(specifier);
    }
  }
  return found;
}

function specifierAt(match: RegExpMatchArray): FoundSpecifier | undefined {
  const specifier = match[2];
  const start = match.indices?.[2]?.[0];
  if (specifier === undefined || start === undefined) {
    return undefined;
  }
  return { specifier, index: start };
}

// Given as a relative path, it is resolved by the checks as one.
function againstFile(specifier: string): string {
  if (ROOTED_OR_RELATIVE.test(specifier)) {
    return specifier;
  }
  return `./${specifier}`;
}

// Without a '[' the call holds one path; a list is read until something that is not a path.
function globPaths(text: string, call: RegExpExecArray): FoundSpecifier[] {
  const isList = call[1] !== undefined;
  const paths: FoundSpecifier[] = [];
  GLOB_PATH.lastIndex = call.index + call[0].length;
  let item = GLOB_PATH.exec(text);
  while (item !== null) {
    const found = specifierAt(item);
    if (found !== undefined) {
      const isLeftOut = found.specifier.startsWith(LEFT_OUT_MARK);
      const specifier = isLeftOut ? found.specifier.slice(LEFT_OUT_MARK.length) : found.specifier;
      paths.push({ specifier, index: found.index });
    }
    if (!isList) {
      return paths;
    }
    item = GLOB_PATH.exec(text);
  }
  return paths;
}

// The specifiers come in the order of the text, so their lines are counted in one pass over it.
function withLines(text: string, found: readonly FoundSpecifier[]): ImportSpecifier[] {
  const specifiers: ImportSpecifier[] = [];
  let line = 1;
  let lineBreak = text.indexOf('\n');
  for (const { specifier, index } of found) {
    while (lineBreak !== -1 && lineBreak < index) {
      line += 1;
      lineBreak = text.indexOf('\n', lineBreak + 1);
    }
    specifiers.push({ specifier, line });
  }
  return specifiers;
}
