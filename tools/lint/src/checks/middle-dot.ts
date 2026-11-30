import { posix } from 'node:path';
import type { Repository, Violation } from '../types/repository.ts';

interface CommentMarks {
  hasLineComments: boolean;
  hasBlockComments: boolean;
  hasMarkupComments: boolean;
}

const INTERFACE_SOURCE = 'apps/web/src/';

// The interface never joins parts with these signs: it uses a line break, separate elements or
// a comma.
const JOINING_SIGN = /[·•]/;

const MESSAGE =
  'The interface does not join parts with "·" or "•": use a line break, separate elements or a comma.';

const SCRIPT_MARKS: CommentMarks = {
  hasLineComments: true,
  hasBlockComments: true,
  hasMarkupComments: false,
};

// A .svelte file is read as one text: markup, script and style are not told apart.
const COMMENT_MARKS_BY_EXTENSION: Readonly<Record<string, CommentMarks>> = {
  '.ts': SCRIPT_MARKS,
  '.js': SCRIPT_MARKS,
  '.css': { hasLineComments: false, hasBlockComments: true, hasMarkupComments: false },
  '.html': { hasLineComments: false, hasBlockComments: false, hasMarkupComments: true },
  '.json': { hasLineComments: false, hasBlockComments: false, hasMarkupComments: false },
  '.svelte': { hasLineComments: true, hasBlockComments: true, hasMarkupComments: true },
};

const LINE_COMMENT_OPEN = '//';
const BLOCK_COMMENT_OPEN = '/*';
const BLOCK_COMMENT_CLOSE = '*/';
const MARKUP_COMMENT_OPEN = '<!--';
const MARKUP_COMMENT_CLOSE = '-->';

// '//' and '/*' open a comment only after whitespace or at a line's start, so that a URL such
// as https://x or a glob such as './*.svelte' is no comment.
const OPENS_COMMENT_AFTER = /\s/;

export function checkMiddleDot(repository: Repository): Violation[] {
  const violations: Violation[] = [];
  for (const path of repository.paths) {
    const marks = COMMENT_MARKS_BY_EXTENSION[posix.extname(path)];
    if (!path.startsWith(INTERFACE_SOURCE) || marks === undefined) {
      continue;
    }
    const lines = withoutComments(repository.read(path), marks).split('\n');
    for (const [index, content] of lines.entries()) {
      if (JOINING_SIGN.test(content)) {
        violations.push({ path, line: index + 1, message: MESSAGE });
      }
    }
  }
  return violations;
}

// A comment turns into spaces and keeps its line breaks, so every line keeps its number.
function withoutComments(text: string, marks: CommentMarks): string {
  let result = '';
  let index = 0;
  while (index < text.length) {
    const commentEnd = commentEndAt(text, index, marks);
    if (commentEnd === undefined) {
      result += text.charAt(index);
      index += 1;
      continue;
    }
    result += text.slice(index, commentEnd).replace(/[^\n]/g, ' ');
    index = commentEnd;
  }
  return result;
}

function commentEndAt(text: string, index: number, marks: CommentMarks): number | undefined {
  if (marks.hasMarkupComments && text.startsWith(MARKUP_COMMENT_OPEN, index)) {
    return endAfter(text, MARKUP_COMMENT_CLOSE, index + MARKUP_COMMENT_OPEN.length);
  }
  const previous = text.charAt(index - 1);
  const isAfterWhitespace = index === 0 || OPENS_COMMENT_AFTER.test(previous);
  if (!isAfterWhitespace) {
    return undefined;
  }
  if (marks.hasBlockComments && text.startsWith(BLOCK_COMMENT_OPEN, index)) {
    return endAfter(text, BLOCK_COMMENT_CLOSE, index + BLOCK_COMMENT_OPEN.length);
  }
  if (marks.hasLineComments && text.startsWith(LINE_COMMENT_OPEN, index)) {
    return lineEnd(text, index);
  }
  return undefined;
}

// A comment that never closes runs to the end of the file.
function endAfter(text: string, close: string, from: number): number {
  const closeStart = text.indexOf(close, from);
  if (closeStart === -1) {
    return text.length;
  }
  return closeStart + close.length;
}

function lineEnd(text: string, from: number): number {
  const lineBreak = text.indexOf('\n', from);
  if (lineBreak === -1) {
    return text.length;
  }
  return lineBreak;
}
