import type { Repository, Violation } from '../types/repository.ts';

const MAX_SVELTE_LINES = 300;
const MAX_SCRIPT_LINES = 100;

const SVELTE_EXTENSION = '.svelte';

// `<script`, its attributes and `>`. A quoted value is taken whole, since it may hold a '>' as
// in generics="T extends Row<string>".
const OPENING_TAG = /<script\b(?:[^>"']|"[^"]*"|'[^']*')*>/;

// The first one after the opening tag ends the block, as a browser and Svelte read it.
const CLOSING_TAG = '</script>';

interface Script {
  start: number;
  openingEnd: number;
  closingStart: number;
}

// Biome counts the script and the style of a .svelte file one by one, never the whole file.
export function checkSvelteLength(repository: Repository): Violation[] {
  const violations: Violation[] = [];
  for (const path of repository.paths) {
    if (!path.endsWith(SVELTE_EXTENSION)) {
      continue;
    }
    const text = repository.read(path);
    violations.push(...longScripts(path, text));
    const lineCount = linesOf(text);
    if (lineCount > MAX_SVELTE_LINES) {
      violations.push({
        path,
        message: `A .svelte file is at most ${MAX_SVELTE_LINES} lines: this one has ${lineCount}.`,
      });
    }
  }
  return violations;
}

function longScripts(path: string, text: string): Violation[] {
  const violations: Violation[] = [];
  let script = nextScript(text, 0);
  while (script !== undefined) {
    const lineCount = scriptLines(text, script);
    if (lineCount > MAX_SCRIPT_LINES) {
      violations.push({
        path,
        line: lineAt(text, script.start),
        message: `A <script> block is at most ${MAX_SCRIPT_LINES} lines: this one has ${lineCount}. Move state and logic into a .svelte.ts module.`,
      });
    }
    script = nextScript(text, script.closingStart + CLOSING_TAG.length);
  }
  return violations;
}

function nextScript(text: string, from: number): Script | undefined {
  const opening = OPENING_TAG.exec(text.slice(from));
  if (opening === null) {
    return undefined;
  }
  const start = from + opening.index;
  const openingEnd = start + opening[0].length;
  const closingStart = text.indexOf(CLOSING_TAG, openingEnd);
  if (closingStart === -1) {
    return undefined;
  }
  return { start, openingEnd, closingStart };
}

// The tags' own lines are left out, so an opening tag spread over several lines, as a long
// generics attribute makes it, does not count as code.
function scriptLines(text: string, script: Script): number {
  const openingEndLine = lineAt(text, script.openingEnd - 1);
  const closingLine = lineAt(text, script.closingStart);
  return Math.max(0, closingLine - openingEndLine - 1);
}

// A final line break ends the last line; it does not open another.
function linesOf(text: string): number {
  const lineCount = text.split('\n').length;
  if (text.endsWith('\n')) {
    return lineCount - 1;
  }
  return lineCount;
}

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}
