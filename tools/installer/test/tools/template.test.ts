import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { BLOCK_BEGIN, BLOCK_END, checkTemplate } from '../../src/tools/template.ts';

const TEMPLATE_FILE = new URL('../../../../apps/shell/installer/installer.nsi', import.meta.url);
const TEMPLATE = await readFile(TEMPLATE_FILE, 'utf8');
const LINES = TEMPLATE.split('\n');

/** The places in LINES of a mark of our two blocks. */
function placesOf(mark: string): [number, number] {
  const first = LINES.indexOf(`  ${mark}`);
  const second = LINES.indexOf(`  ${mark}`, first + 1);
  if (first === -1 || second === -1) {
    throw new Error(`the template does not hold "${mark}" twice`);
  }
  return [first, second];
}

const [FIRST_BEGIN, SECOND_BEGIN] = placesOf(BLOCK_BEGIN);
const [FIRST_END, SECOND_END] = placesOf(BLOCK_END);
const FIRST_BLOCK = LINES.slice(FIRST_BEGIN, FIRST_END + 1);
const WITHOUT_SECOND = LINES.toSpliced(SECOND_BEGIN, SECOND_END + 1 - SECOND_BEGIN);
const UNTOUCHED = WITHOUT_SECOND.toSpliced(FIRST_BEGIN, FIRST_BLOCK.length);

/** The template whose first block holds these lines and no others. */
function withFirstBlock(...lines: string[]): string[] {
  return LINES.toSpliced(FIRST_BEGIN + 1, FIRST_BLOCK.length - 2, ...lines);
}

/** The template with one more line at the start of its first block. */
function withLineInBlock(line: string): string[] {
  return LINES.toSpliced(FIRST_BEGIN + 1, 0, line);
}

function whatIsFound(lines: readonly string[]): string[] {
  return checkTemplate(lines.join('\n')).map((finding) => finding.what);
}

test("the repository's own template is the bundler's with our two blocks", () => {
  expect(checkTemplate(TEMPLATE)).toEqual([]);
});

test('a checkout with CRLF ends is read the same', () => {
  expect(checkTemplate(TEMPLATE.replaceAll('\n', '\r\n'))).toEqual([]);
});

test.each<[string, string[], string[]]>([
  ["the bundler's file untouched", UNTOUCHED, ['block_count']],
  ['both blocks', LINES, []],
  ['one block', WITHOUT_SECOND, ['block_count']],
  [
    'a begin that is not closed',
    LINES.toSpliced(FIRST_END, 1),
    ['begin_inside_block', 'block_count', 'rest_differs'],
  ],
  ['a block of comments only', withFirstBlock('  ; one', '  # another', ''), ['no_instruction']],
  ['an empty block', withFirstBlock(), ['no_instruction']],
  ['a line changed outside the blocks', LINES.with(0, 'Unicode false'), ['rest_differs']],
  ['a begin twice', withLineInBlock(`  ${BLOCK_BEGIN}`), ['begin_inside_block']],
  ['three blocks', LINES.toSpliced(FIRST_END + 1, 0, ...FIRST_BLOCK), ['block_count']],
  ['an end twice', LINES.toSpliced(FIRST_END, 0, `  ${BLOCK_END}`), ['end_without_begin']],
  [
    'a last block that is not closed',
    LINES.toSpliced(SECOND_END, 1),
    ['block_not_closed', 'block_count', 'rest_differs'],
  ],
  ['a block comment opened in a block', withLineInBlock('  /* a note'), ['block_comment']],
  ['a continued line in a block', withLineInBlock('  StrCpy $R0 \\'), ['continued_line']],
  ['a continued comment in a block', withLineInBlock('  ; a note \\'), ['continued_line']],
])('finds what is wrong: %s', (_name, lines, whats) => {
  expect(whatIsFound(lines)).toEqual(whats);
});

test.each<[string, string[], number]>([
  ['none', UNTOUCHED, 0],
  ['one', WITHOUT_SECOND, 1],
  ['three', LINES.toSpliced(FIRST_END + 1, 0, ...FIRST_BLOCK), 3],
])('says how many blocks there are: %s', (_name, lines, count) => {
  const [finding] = checkTemplate(lines.join('\n'));
  expect(finding?.detail).toBe(`whole blocks of ours in the template: ${count}, not 2`);
});

test('names the line as an editor counts it', () => {
  const lines = withLineInBlock('  /* a note');
  const [finding] = checkTemplate(lines.join('\n'));
  expect(finding?.detail).toBe(`line ${lines.indexOf('  /* a note') + 1} holds /*`);
});
