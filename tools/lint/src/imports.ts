import { posix } from 'node:path';
import type { ImportSpecifier } from './types/imports.ts';

// Each pattern captures the quote and then the specifier. The text is read as text, not parsed:
// a check needs only the specifiers, and a .svelte file holds its imports in a script block.
const FROM_CLAUSE = /\bfrom\s*(['"])([^'"\r\n]+)\1/g;
const BARE_IMPORT = /\bimport\s*(['"])([^'"\r\n]+)\1/g;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*(['"])([^'"\r\n]+)\1/g;

const IMPORT_FORMS = [FROM_CLAUSE, BARE_IMPORT, DYNAMIC_IMPORT];

const RELATIVE_PREFIXES = ['./', '../'];

export function importSpecifiers(text: string): ImportSpecifier[] {
  const found: { specifier: string; index: number }[] = [];
  for (const form of IMPORT_FORMS) {
    for (const match of text.matchAll(form)) {
      const specifier = match[2];
      if (specifier !== undefined) {
        found.push({ specifier, index: match.index });
      }
    }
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

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}
