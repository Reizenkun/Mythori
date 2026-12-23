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

/** One of our blocks as it stands in LINES, its two marks counted. */
interface OwnBlock {
  begin: number;
  end: number;
  lines: string[];
}

function placesOf(mark: string): number[] {
  return [...LINES.keys()].filter((index) => LINES[index]?.trim() === mark);
}

const BEGINS = placesOf(BLOCK_BEGIN);
const ENDS = placesOf(BLOCK_END);

function ownBlock(index: number): OwnBlock {
  const begin = BEGINS[index];
  const end = ENDS[index];
  if (begin === undefined || end === undefined || BEGINS.length !== 6 || ENDS.length !== 6) {
    throw new Error('the template does not hold six blocks');
  }
  return { begin, end, lines: LINES.slice(begin, end + 1) };
}

/** What an older setup file says, in each language. */
const STRINGS = ownBlock(0);
/** Makes a start without /S run as with /P. */
const PASSIVE = ownBlock(1);
/** The box over a newer version. */
const BOX = ownBlock(2);
/** Opens the program at the end. */
const OPEN = ownBlock(3);
/** Takes the stored language in the uninstaller, and begins what is left out of it. */
const STORED = ownBlock(4);
/** Ends what is left out of the uninstaller. */
const LEFT_OUT_END = ownBlock(5);

function without(...blocks: OwnBlock[]): string[] {
  return LINES.filter((_line, index) =>
    blocks.every(({ begin, end }) => index < begin || index > end),
  );
}

/** The template with a block taken from its place and put before the line that LINES has there. */
function movedBefore(block: OwnBlock, place: number): string[] {
  const at = place > block.begin ? place - block.lines.length : place;
  return without(block).toSpliced(at, 0, ...block.lines);
}

const UNTOUCHED = without(STRINGS, PASSIVE, BOX, OPEN, STORED, LEFT_OUT_END);
const FIVE_BLOCKS = without(LEFT_OUT_END);
const SEVEN_BLOCKS = LINES.toSpliced(LEFT_OUT_END.end + 1, 0, ...PASSIVE.lines);
const INSTALL_SECTION = LINES.indexOf('Section Install');
const OPEN_IN_INSTALL_SECTION = movedBefore(OPEN, INSTALL_SECTION + 1);

/** The template whose passive block holds these lines and no others. */
function withPassiveBlock(...lines: string[]): string[] {
  return LINES.toSpliced(PASSIVE.begin + 1, PASSIVE.lines.length - 2, ...lines);
}

/** The template with one more line at the start of its passive block. */
function withLineInBlock(line: string): string[] {
  return LINES.toSpliced(PASSIVE.begin + 1, 0, line);
}

/** The template with a line of a block, counted from the block's begin, written otherwise. */
function withBlockLine(block: OwnBlock, index: number, change: (line: string) => string): string[] {
  return LINES.with(block.begin + index, change(block.lines[index] ?? ''));
}

function whatIsFound(lines: readonly string[]): string[] {
  return checkTemplate(lines.join('\n')).map((finding) => finding.what);
}

describe('checkTemplate', () => {
  test("the repository's own template is the bundler's with our blocks", () => {
    expect(checkTemplate(TEMPLATE)).toEqual([]);
  });

  test('a checkout with CRLF ends is read the same', () => {
    expect(checkTemplate(TEMPLATE.replaceAll('\n', '\r\n'))).toEqual([]);
  });

  test.each<[string, string[], string[]]>([
    ["the bundler's file untouched", UNTOUCHED, ['block_count', 'blocks_differ']],
    ['all six blocks', LINES, []],
    ['five blocks', FIVE_BLOCKS, ['block_count', 'blocks_differ']],
    [
      'the texts left out',
      without(STRINGS),
      ['block_count', ...Array<string>(5).fill('block_place'), 'blocks_differ'],
    ],
    [
      'the box left out',
      without(BOX),
      ['block_count', ...Array<string>(3).fill('block_place'), 'blocks_differ'],
    ],
    [
      'the stored language left out',
      without(STORED),
      ['block_count', 'block_place', 'blocks_differ'],
    ],
    [
      'a begin that is not closed',
      LINES.toSpliced(PASSIVE.end, 1),
      [
        'begin_inside_block',
        'block_count',
        ...Array<string>(3).fill('block_place'),
        'blocks_differ',
        'rest_differs',
      ],
    ],
    ['a line changed outside the blocks', LINES.with(0, 'Unicode false'), ['rest_differs']],
    ['a begin twice', withLineInBlock(`  ${BLOCK_BEGIN}`), ['begin_inside_block']],
    ['seven blocks', SEVEN_BLOCKS, ['block_count', 'blocks_differ']],
    ['an end twice', LINES.toSpliced(PASSIVE.end, 0, `  ${BLOCK_END}`), ['end_without_begin']],
    [
      'a last block that is not closed',
      LINES.toSpliced(LEFT_OUT_END.end, 1),
      ['block_not_closed', 'block_count', 'blocks_differ', 'rest_differs'],
    ],
    ['the passive block one line lower', movedBefore(PASSIVE, PASSIVE.end + 2), ['block_place']],
    ['the opening block in another section', OPEN_IN_INSTALL_SECTION, ['block_place']],
    ['the texts inside the function', movedBefore(STRINGS, STRINGS.end + 2), ['block_place']],
    ["the box after the bundler's own", movedBefore(BOX, BOX.end + 2), ['block_place']],
    ['the box before the branch it stands in', movedBefore(BOX, BOX.begin - 1), ['block_place']],
    [
      'what is left out ended before the line it is for',
      movedBefore(LEFT_OUT_END, LEFT_OUT_END.begin - 1),
      ['block_place'],
    ],
    [
      'the question no longer left out',
      withBlockLine(STORED, 8, (line) => line.replace('!if 0', '!if 1')),
      ['blocks_differ'],
    ],
    ['the stored language not taken', LINES.toSpliced(STORED.begin + 6, 1), ['blocks_differ']],
    [
      'what is left out without its end',
      LINES.toSpliced(LEFT_OUT_END.end - 1, 1),
      ['blocks_differ'],
    ],
    ['the box without the end of the setup', LINES.toSpliced(BOX.end - 1, 1), ['blocks_differ']],
    [
      'one word of a translation changed',
      withBlockLine(STRINGS, 3, (line) => line.replace('Mythori', 'It')),
      ['blocks_differ'],
    ],
    ['one more line in a block', withLineInBlock('  SetErrorLevel 1'), ['blocks_differ']],
    [
      'a line of a block changed',
      withBlockLine(PASSIVE, 3, (line) => line.replace('PassiveMode 1', 'PassiveMode 0')),
      ['blocks_differ'],
    ],
    [
      'a comment of a block changed',
      withBlockLine(PASSIVE, 1, (line) => line.replace('nothing', 'a lot')),
      ['blocks_differ'],
    ],
    ['a block of comments only', withPassiveBlock('  ; one', '  # another', ''), ['blocks_differ']],
    ['an empty block', withPassiveBlock(), ['blocks_differ']],
    ['a block comment opened in a block', withLineInBlock('  /* a note'), ['blocks_differ']],
    ['a continued line in a block', withLineInBlock('  StrCpy $R0 \\'), ['blocks_differ']],
    ['a continued comment in a block', withLineInBlock('  ; a note \\'), ['blocks_differ']],
  ])('finds what is wrong: %s', (_name, lines, whats) => {
    expect(whatIsFound(lines)).toEqual(whats);
  });

  test.each<[string, string[], number]>([
    ['none', UNTOUCHED, 0],
    ['five', FIVE_BLOCKS, 5],
    ['seven', SEVEN_BLOCKS, 7],
  ])('says how many blocks there are: %s', (_name, lines, count) => {
    const details = checkTemplate(lines.join('\n')).map(({ detail }) => detail);
    expect(details).toContain(`whole blocks of ours in the template: ${count}, not 6`);
  });

  test('names the line as an editor counts it', () => {
    const [finding] = checkTemplate(withLineInBlock(`  ${BLOCK_BEGIN}`).join('\n'));
    expect(finding?.detail).toMatch(`line ${PASSIVE.begin + 2} begins a block`);
  });

  test('says where a block stands and where it should', () => {
    const [finding] = checkTemplate(OPEN_IN_INSTALL_SECTION.join('\n'));
    const ours = STRINGS.lines.length + PASSIVE.lines.length + BOX.lines.length;
    const stands = INSTALL_SECTION + 1 - ours;
    expect(finding?.detail).toContain(`${stands} lines`);
    expect(finding?.detail).toContain('not 798');
  });
});

test('the box stands in the branch the bundler takes for an older setup started with a window', () => {
  expect(LINES[BOX.begin - 1]?.trim()).toBe(`$\{Else}`);
  expect(LINES[BOX.end + 1]?.trim()).toBe('MessageBox MB_ICONSTOP "$(silentDowngrades)"');
  expect(BOX.lines.slice(1, -1).map((line) => line.trim())).toEqual([
    '; The text below this block sends the user to another setup, and there is none.',
    'MessageBox MB_ICONSTOP "$(mythoriNewerInstalled)"',
    'Abort',
  ]);
});

test('an older setup file has its text in each language, before the function that shows it', () => {
  const [comment, ...strings] = STRINGS.lines.slice(1, -1);
  expect(comment).toMatch(/^; /);
  const form = /^LangString mythoriNewerInstalled \$\{(LANG_[A-Z]+)\} "([^"]*)"$/;
  const found = strings.map((line) => form.exec(line));
  expect(found.map((match) => match?.[1])).toEqual([
    'LANG_ENGLISH',
    'LANG_RUSSIAN',
    'LANG_SIMPCHINESE',
    'LANG_KOREAN',
  ]);
  const texts = found.map((match) => match?.[2] ?? '');
  expect(texts[0]).toBe(
    'A newer version of Mythori is already installed. Nothing was changed. To install this older version, uninstall Mythori first.',
  );
  for (const text of texts) {
    expect(text.split('Mythori')).toHaveLength(3);
    expect(text).not.toMatch(/[!·•]/);
  }
  expect(new Set(texts).size).toBe(texts.length);
  expect(LINES[STRINGS.end + 1]).toBe('Function .onInit');
});

test('the uninstaller takes the stored language and leaves the question out', () => {
  const question = '!insertmacro MUI_UNGETLANGUAGE';
  const trimmed = LINES.map((line) => line.trim());
  expect(trimmed.slice(STORED.end + 1, LEFT_OUT_END.begin)).toEqual([question]);
  expect(trimmed.filter((line) => line === question)).toHaveLength(1);
  expect(trimmed.slice(STORED.begin + 1, STORED.end)).toEqual([
    expect.stringMatching(/^; /),
    expect.stringMatching(/^; /),
    expect.stringMatching(/^; /),
    `ReadRegStr $R0 "$\{MUI_LANGDLL_REGISTRY_ROOT}" "$\{MUI_LANGDLL_REGISTRY_KEY}" "$\{MUI_LANGDLL_REGISTRY_VALUENAME}"`,
    `$\{If} $R0 != ""`,
    'StrCpy $LANGUAGE $R0',
    `$\{EndIf}`,
    '!if 0',
  ]);
  expect(trimmed.slice(LEFT_OUT_END.begin + 1, LEFT_OUT_END.end)).toEqual([
    expect.stringMatching(/^; /),
    '!endif',
  ]);
  const inside = LINES.slice(0, STORED.begin).findLast((line) => line.startsWith('Function'));
  expect(inside).toBe('Function un.onInit');
});

test('blocksOf gives the lines of all six blocks without their marks', () => {
  const blocks = blocksOf(TEMPLATE);
  expect(blocks.map((lines) => lines.length)).toEqual([5, 4, 3, 12, 8, 2]);
  expect(blocks[1]).toContain('StrCpy $PassiveMode 1');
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
