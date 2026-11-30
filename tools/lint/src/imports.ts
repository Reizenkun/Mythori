import { posix } from 'node:path';
import type { ImportSpecifier } from './types/imports.ts';

interface FoundSpecifier {
  specifier: string;
  index: number;
}

// The text is read as text, not parsed: a check needs only the specifiers, and a .svelte file
// holds its imports in a script block. A form inside a comment is read too.

// Whitespace and comments between two tokens. A block comment ends at its own first '*/', or
// one comment stretches over the next and an import is read twice. A line comment runs to the
// end of its line: read any shorter, a line of many '//' takes seconds, doubling with each one.
const GAP = String.raw`(?:\s|/\*(?:[^*]|\*(?!/))*\*/|//[^\r\n]*(?=[\r\n]|$))*`;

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
const TYPE_REFERENCE = formOf(String.raw`///\s*<reference\s+(?:path|types)\s*=\s*${STRING}`);

const SPECIFIER_FORMS = [
  FROM_CLAUSE,
  BARE_IMPORT,
  DYNAMIC_IMPORT,
  REQUIRE_CALL,
  META_RESOLVE,
  FILE_URL,
  TYPE_REFERENCE,
];

// Vite's glob takes one text or a list of texts: group 1 is the whole of it.
const GLOB_CALL = formOf(
  String.raw`${IMPORT_META}glob${GAP}\(${GAP}(\[[^\]]*\]|(['"\`])[^'"\`\r\n]+\2)`,
);
const GLOB_PATH = formOf(TEXT);

// A path of a glob list that leaves files out still names the folder it reaches into.
const LEFT_OUT_MARK = '!';

const RELATIVE_PREFIXES = ['./', '../'];

export function importSpecifiers(text: string): ImportSpecifier[] {
  const found: FoundSpecifier[] = [];
  for (const form of SPECIFIER_FORMS) {
    for (const match of text.matchAll(form)) {
      const specifier = specifierAt(match, 0);
      if (specifier !== undefined) {
        found.push(specifier);
      }
    }
  }
  for (const call of text.matchAll(GLOB_CALL)) {
    found.push(...globPaths(call));
  }
  found.sort((left, right) => left.index - right.index);
  return found.map(({ specifier, index }) => ({ specifier, line: lineAt(text, index) }));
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

function specifierAt(match: RegExpMatchArray, offset: number): FoundSpecifier | undefined {
  const specifier = match[2];
  const start = match.indices?.[2]?.[0];
  if (specifier === undefined || start === undefined) {
    return undefined;
  }
  return { specifier, index: offset + start };
}

function globPaths(call: RegExpMatchArray): FoundSpecifier[] {
  const argument = call[1];
  const argumentStart = call.indices?.[1]?.[0];
  if (argument === undefined || argumentStart === undefined) {
    return [];
  }
  const paths: FoundSpecifier[] = [];
  for (const path of argument.matchAll(GLOB_PATH)) {
    const found = specifierAt(path, argumentStart);
    if (found === undefined) {
      continue;
    }
    const isLeftOut = found.specifier.startsWith(LEFT_OUT_MARK);
    const specifier = isLeftOut ? found.specifier.slice(LEFT_OUT_MARK.length) : found.specifier;
    paths.push({ specifier, index: found.index });
  }
  return paths;
}

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}
