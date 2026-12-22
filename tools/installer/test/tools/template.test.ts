import { readFile } from 'node:fs/promises';
import { describe, expect, test } from 'vitest';
import {
  BLOCK_BEGIN,
  BLOCK_END,
  blocksOf,
  checkTemplate,
  releaseFinding,
  TEMPLATE_TAG,
} from '../../src/tools/template.ts';

const INSTALLER_FOLDER = new URL('../../../../apps/shell/installer/', import.meta.url);
const TEMPLATE = await readFile(new URL('installer.nsi', INSTALLER_FOLDER), 'utf8');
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
const SECOND_BLOCK = LINES.slice(SECOND_BEGIN, SECOND_END + 1);
const WITHOUT_SECOND = LINES.toSpliced(SECOND_BEGIN, SECOND_BLOCK.length);
const UNTOUCHED = WITHOUT_SECOND.toSpliced(FIRST_BEGIN, FIRST_BLOCK.length);
const INSTALL_SECTION = LINES.indexOf('Section Install');

/** The template whose first block holds these lines and no others. */
function withFirstBlock(...lines: string[]): string[] {
  return LINES.toSpliced(FIRST_BEGIN + 1, FIRST_BLOCK.length - 2, ...lines);
}

/** The template with one more line at the start of its first block. */
function withLineInBlock(line: string): string[] {
  return LINES.toSpliced(FIRST_BEGIN + 1, 0, line);
}

/** The template with a line of its first block, counted from the block's begin, written otherwise. */
function withBlockLine(index: number, change: (line: string) => string): string[] {
  return LINES.with(FIRST_BEGIN + index, change(FIRST_BLOCK[index] ?? ''));
}

function whatIsFound(lines: readonly string[]): string[] {
  return checkTemplate(lines.join('\n')).map((finding) => finding.what);
}

describe('checkTemplate', () => {
  test("the repository's own template is the bundler's with our two blocks", () => {
    expect(checkTemplate(TEMPLATE)).toEqual([]);
  });

  test('a checkout with CRLF ends is read the same', () => {
    expect(checkTemplate(TEMPLATE.replaceAll('\n', '\r\n'))).toEqual([]);
  });

  test.each<[string, string[], string[]]>([
    ["the bundler's file untouched", UNTOUCHED, ['block_count', 'blocks_differ']],
    ['both blocks', LINES, []],
    ['one block', WITHOUT_SECOND, ['block_count', 'blocks_differ']],
    [
      'a begin that is not closed',
      LINES.toSpliced(FIRST_END, 1),
      ['begin_inside_block', 'block_count', 'blocks_differ', 'rest_differs'],
    ],
    ['a line changed outside the blocks', LINES.with(0, 'Unicode false'), ['rest_differs']],
    ['a begin twice', withLineInBlock(`  ${BLOCK_BEGIN}`), ['begin_inside_block']],
    [
      'three blocks',
      LINES.toSpliced(SECOND_END + 1, 0, ...FIRST_BLOCK),
      ['block_count', 'blocks_differ'],
    ],
    ['an end twice', LINES.toSpliced(FIRST_END, 0, `  ${BLOCK_END}`), ['end_without_begin']],
    [
      'a last block that is not closed',
      LINES.toSpliced(SECOND_END, 1),
      ['block_not_closed', 'block_count', 'blocks_differ', 'rest_differs'],
    ],
    [
      'the first block one line lower',
      UNTOUCHED.toSpliced(SECOND_BEGIN - FIRST_BLOCK.length, 0, ...SECOND_BLOCK).toSpliced(
        FIRST_BEGIN + 1,
        0,
        ...FIRST_BLOCK,
      ),
      ['block_place'],
    ],
    [
      'the second block in another section',
      WITHOUT_SECOND.toSpliced(INSTALL_SECTION + 1, 0, ...SECOND_BLOCK),
      ['block_place'],
    ],
    ['one more line in a block', withLineInBlock('  SetErrorLevel 1'), ['blocks_differ']],
    [
      'a line of a block changed',
      withBlockLine(3, (line) => line.replace('PassiveMode 1', 'PassiveMode 0')),
      ['blocks_differ'],
    ],
    [
      'a comment of a block changed',
      withBlockLine(1, (line) => line.replace('nothing', 'a lot')),
      ['blocks_differ'],
    ],
    ['a block of comments only', withFirstBlock('  ; one', '  # another', ''), ['blocks_differ']],
    ['an empty block', withFirstBlock(), ['blocks_differ']],
    ['a block comment opened in a block', withLineInBlock('  /* a note'), ['blocks_differ']],
    ['a continued line in a block', withLineInBlock('  StrCpy $R0 \\'), ['blocks_differ']],
    ['a continued comment in a block', withLineInBlock('  ; a note \\'), ['blocks_differ']],
  ])('finds what is wrong: %s', (_name, lines, whats) => {
    expect(whatIsFound(lines)).toEqual(whats);
  });

  test.each<[string, string[], number]>([
    ['none', UNTOUCHED, 0],
    ['one', WITHOUT_SECOND, 1],
    ['three', LINES.toSpliced(FIRST_END + 1, 0, ...FIRST_BLOCK), 3],
  ])('says how many blocks there are: %s', (_name, lines, count) => {
    const details = checkTemplate(lines.join('\n')).map(({ detail }) => detail);
    expect(details).toContain(`whole blocks of ours in the template: ${count}, not 2`);
  });

  test('names the line as an editor counts it', () => {
    const [finding] = checkTemplate(withLineInBlock(`  ${BLOCK_BEGIN}`).join('\n'));
    expect(finding?.detail).toMatch(`line ${FIRST_BEGIN + 2} begins a block`);
  });

  test('says where a block stands and where it should', () => {
    const lines = WITHOUT_SECOND.toSpliced(INSTALL_SECTION + 1, 0, ...SECOND_BLOCK);
    const [finding] = checkTemplate(lines.join('\n'));
    const stands = INSTALL_SECTION + 1 - FIRST_BLOCK.length;
    expect(finding?.detail).toContain(`${stands} lines`);
    expect(finding?.detail).toContain('not 798');
  });
});

test('blocksOf gives the lines of both blocks without their marks', () => {
  const blocks = blocksOf(TEMPLATE);
  expect(blocks.map((lines) => lines.length)).toEqual([4, 12]);
  expect(blocks[0]).toContain('StrCpy $PassiveMode 1');
  expect(blocks.flat()).not.toContain(BLOCK_BEGIN);
  expect(blocks.flat()).not.toContain(BLOCK_END);
});

describe('releaseFinding', () => {
  test("the template's own release passes", () => {
    expect(releaseFinding('2.12.6')).toBeNull();
  });

  test('another release is a finding that names both', () => {
    const finding = releaseFinding('2.13.0');
    expect(finding?.what).toBe('bundler_release');
    expect(finding?.detail).toContain('2.13.0');
    expect(finding?.detail).toContain('2.12.6');
  });
});

test("the template's notice names its release and its licence, whose text lies beside it", async () => {
  const notice = await readFile(new URL('template-notice.md', INSTALLER_FOLDER), 'utf8');
  expect(notice).toContain(TEMPLATE_TAG);
  expect(notice).toContain('template-license.txt');
  const licence = await readFile(new URL('template-license.txt', INSTALLER_FOLDER), 'utf8');
  expect(licence).toContain('Tauri Apps Contributors');
  expect(licence).toContain('Permission is hereby granted');
});
