import type { Repository, Violation } from '../types/repository.ts';

const MAX_SVELTE_LINES = 300;
const MAX_SCRIPT_LINES = 100;

const SVELTE_EXTENSION = '.svelte';

// A markup comment, or `<script` with its attributes and `>`, whichever stands first. Svelte's
// tag name ends at whitespace, '/' or '>', so <script-panel> is no script. A quoted value is
// taken whole, since it may hold a '>' as in generics="T extends Row<string>". A plain character
// of an attribute is never '<': else the search ran over the rest of a line from every
// '<script' on it, seconds on a long one.
const COMMENT_OR_OPENING_TAG = /<!--|<script(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/g;
const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';

// The first one after the opening tag ends the block, as Svelte's parser reads it: whitespace,
// line breaks too, may stand before the '>'.
const CLOSING_TAG = /<\/script\s*>/g;

interface Script {
  start: number;
  openingEnd: number;
  closingStart: number;
  closingEnd: number;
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
    script = nextScript(text, script.closingEnd);
  }
  return violations;
}

function nextScript(text: string, from: number): Script | undefined {
  const opening = nextOpeningTag(text, from);
  if (opening === null) {
    return undefined;
  }
  const start = opening.index;
  const openingEnd = start + opening[0].length;
  CLOSING_TAG.lastIndex = openingEnd;
  const closing = CLOSING_TAG.exec(text);
  if (closing === null) {
    return undefined;
  }
  return {
    start,
    openingEnd,
    closingStart: closing.index,
    closingEnd: closing.index + closing[0].length,
  };
}

// A tag inside a markup comment opens no script, so a comment that stands first is passed
// over. The search goes on after a script's closing tag, so a '<!--' inside a script is no
// comment.
function nextOpeningTag(text: string, from: number): RegExpExecArray | null {
  let found = searchAt(text, from);
  while (found !== null && found[0] === COMMENT_OPEN) {
    const commentEnd = text.indexOf(COMMENT_CLOSE, found.index + COMMENT_OPEN.length);
    const searchFrom = commentEnd === -1 ? text.length : commentEnd + COMMENT_CLOSE.length;
    found = searchAt(text, searchFrom);
  }
  return found;
}

// The pattern is global so that a search starts at an offset without copying the text.
function searchAt(text: string, from: number): RegExpExecArray | null {
  COMMENT_OR_OPENING_TAG.lastIndex = from;
  return COMMENT_OR_OPENING_TAG.exec(text);
}

// The tags' own lines are left out, so an opening tag spread over several lines, as a long
// generics attribute makes it, does not count as code. The line breaks are counted inside the
// block only, so a file of many scripts is read once.
function scriptLines(text: string, script: Script): number {
  const block = text.slice(script.openingEnd - 1, script.closingStart);
  const lineBreaks = block.split('\n').length - 1;
  return Math.max(0, lineBreaks - 1);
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
