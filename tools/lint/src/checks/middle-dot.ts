import { posix } from 'node:path';
import { isInInterfaceTestFolder } from '../layout.ts';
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

// The sign as markup, a script or JSON writes it without the character: the screen shows the
// sign all the same. Svelte reads a name only in its exact case, and the ';' as optional.
const WRITTEN_FORMS = [
  /&(?:middot|centerdot|CenterDot|bull|bullet)\b/,
  /&#0*(?:183|8226)(?![0-9])/,
  /&#x0*(?:b7|2022)(?![0-9a-f])/i,
  /\\u(?:00b7|2022)/i,
  /\\u\{0*(?:b7|2022)\}/i,
  /\\xb7/i,
];

// The sign as CSS escapes it, read only where CSS may stand: in a script '\b7' is a backspace
// and a 7.
const STYLE_FORMS = [/\\0{0,4}b7(?![0-9a-f])/i, /\\0{0,2}2022(?![0-9a-f])/i];
const STYLE_EXTENSIONS = ['.css', '.svelte'];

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
  '.mts': SCRIPT_MARKS,
  '.cts': SCRIPT_MARKS,
  '.tsx': SCRIPT_MARKS,
  '.js': SCRIPT_MARKS,
  '.mjs': SCRIPT_MARKS,
  '.cjs': SCRIPT_MARKS,
  '.jsx': SCRIPT_MARKS,
  '.css': { hasLineComments: false, hasBlockComments: true, hasMarkupComments: false },
  '.html': { hasLineComments: false, hasBlockComments: false, hasMarkupComments: true },
  '.svg': { hasLineComments: false, hasBlockComments: false, hasMarkupComments: true },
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
    const extension = posix.extname(path);
    const marks = COMMENT_MARKS_BY_EXTENSION[extension];
    const isInterfaceText = path.startsWith(INTERFACE_SOURCE) && marks !== undefined;
    if (!isInterfaceText) {
      continue;
    }
    const forms = formsOf(path, extension);
    const lines = withoutComments(repository.read(path), marks).split('\n');
    for (const [index, content] of lines.entries()) {
      const hasSign = forms.some((form) => form.test(content));
      if (hasSign) {
        violations.push({ path, line: index + 1, message: MESSAGE });
      }
    }
  }
  return violations;
}

// A test that needs the sign writes it in another form, so a file of the interface's tests, a
// helper too, is read for the sign itself.
function formsOf(path: string, extension: string): readonly RegExp[] {
  if (isInInterfaceTestFolder(path)) {
    return [JOINING_SIGN];
  }
  if (STYLE_EXTENSIONS.includes(extension)) {
    return [JOINING_SIGN, ...WRITTEN_FORMS, ...STYLE_FORMS];
  }
  return [JOINING_SIGN, ...WRITTEN_FORMS];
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
