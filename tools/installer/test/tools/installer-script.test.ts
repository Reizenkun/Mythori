import { readFile } from 'node:fs/promises';
import { describe, expect, test } from 'vitest';
import { checkInstallerScript } from '../../src/tools/installer-script.ts';
import { BLOCK_BEGIN, BLOCK_END } from '../../src/tools/template.ts';
import type { Finding, ScriptEvidence } from '../../src/types/installer.ts';
import type { StageReport } from '../../src/types/stage.ts';
import { filledTemplate } from '../filled-template.ts';

const TEMPLATE_FILE = new URL('../../../../apps/shell/installer/installer.nsi', import.meta.url);
const TEMPLATE = await readFile(TEMPLATE_FILE, 'utf8');
const SHELL = 'C:\\work\\apps\\shell';
const STAGE_FOLDER = `${SHELL}\\target\\stage`;
const SCRIPT_FOLDER = `${SHELL}\\target\\release\\nsis\\x64`;
const PROGRAM_FILE = `${SHELL}\\target\\release\\mythori-shell.exe`;
const PATHS = ['runtime/node.exe', 'runtime/backend/backend.mjs', 'licenses/node.txt'];

const LINES = filledTemplate(TEMPLATE, {
  stageFolder: STAGE_FOLDER,
  scriptFolder: SCRIPT_FOLDER,
  programFile: PROGRAM_FILE,
  paths: PATHS,
});
const MODE_LINE = '!define INSTALLMODE "currentUser"';
const DOWNGRADES_LINE = '!define ALLOWDOWNGRADES "false"';
const SOURCE_LINE = `!define MAINBINARYSRCPATH "${PROGRAM_FILE}"`;
const LANGUAGE_LINE = `!include "${SCRIPT_FOLDER}\\English.nsh"`;
const PROGRAM_LINE = `File "$\{MAINBINARYSRCPATH}"`;
const OUT_PATH_LINE = 'SetOutPath $INSTDIR';
const NODE_LINE = installLine('runtime\\node.exe');
const LAST_FILE_LINE = installLine('licenses\\node.txt');
const REMOVE_NODE_LINE = 'Delete "$INSTDIR\\runtime\\node.exe"';

function installLine(target: string, source = `${STAGE_FOLDER}\\${target}`): string {
  return `File /a "/oname=${target}" "${source}"`;
}

function isResource(line: string): boolean {
  return line.startsWith('File /a "/oname=');
}

function isStagedRemoval(line: string): boolean {
  return PATHS.some((path) => line === `Delete "$INSTDIR\\${path.replaceAll('/', '\\')}"`);
}

/** Where in the lines the one line with this text stands. */
function placeOf(text: string, lines = LINES): number {
  const places = [...lines.keys()].filter((index) => lines[index]?.trim() === text);
  const [place] = places;
  if (place === undefined || places.length !== 1) {
    throw new Error(`the filled template holds "${text}" ${places.length} times, not once`);
  }
  return place;
}

/** The script with these lines in place of the one with this text; with none, without it. */
function replaced(text: string, ...lines: string[]): string[] {
  return LINES.toSpliced(placeOf(text), 1, ...lines);
}

function after(text: string, ...lines: string[]): string[] {
  return LINES.toSpliced(placeOf(text) + 1, 0, ...lines);
}

/** The script with the chosen lines taken from their place and put after the line with this text. */
function moved(isChosen: (line: string) => boolean, text: string): string[] {
  const rest = LINES.filter((line) => !isChosen(line.trim()));
  return rest.toSpliced(
    placeOf(text, rest) + 1,
    0,
    ...LINES.filter((line) => isChosen(line.trim())),
  );
}

/** Where each of our two blocks begins and how many lines it has, its marks counted. */
const BLOCKS = [...LINES.keys()]
  .filter((index) => LINES[index]?.trim() === BLOCK_BEGIN)
  .map((begin) => ({
    begin,
    length: LINES.slice(begin).findIndex((line) => line.trim() === BLOCK_END) + 1,
  }));

/** The script with our two blocks, each given as its lines, put in place of the ones it has. */
function withBlocks(change: (first: string[], second: string[]) => [string[], string[]]): string[] {
  const [first, second] = BLOCKS;
  if (first === undefined || second === undefined || BLOCKS.length !== 2) {
    throw new Error('the filled template does not hold two blocks');
  }
  const [newFirst, newSecond] = change(
    LINES.slice(first.begin, first.begin + first.length),
    LINES.slice(second.begin, second.begin + second.length),
  );
  return LINES.toSpliced(second.begin, second.length, ...newSecond).toSpliced(
    first.begin,
    first.length,
    ...newFirst,
  );
}

function stageOf(paths: readonly string[]): StageReport {
  return {
    node: { version: 'v1.2.3', sha256: '' },
    vcLibraries: { folder: '', names: [] },
    files: paths.map((path) => ({ path, bytes: 1 })),
    totalBytes: paths.length,
  };
}

function check(lines: readonly string[], other: Partial<ScriptEvidence> = {}): Finding[] {
  return checkInstallerScript({
    // The bundler begins the script with a byte order mark.
    scriptText: `\uFEFF${lines.join('\n')}`,
    scriptFolder: SCRIPT_FOLDER,
    templateText: TEMPLATE,
    stage: stageOf(PATHS),
    stageFolder: STAGE_FOLDER,
    programFile: PROGRAM_FILE,
    ...other,
  });
}

function whatIsFound(lines: readonly string[], other: Partial<ScriptEvidence> = {}): string[] {
  return check(lines, other)
    .map(({ what }) => what)
    .sort();
}

describe("the repository's template filled in for the stage is clean", () => {
  test('as the bundler writes it', () => {
    expect(check(LINES)).toEqual([]);
  });

  test('with CRLF line ends', () => {
    expect(check(LINES, { scriptText: LINES.join('\r\n') })).toEqual([]);
  });

  test.each([
    ['with forward slashes', 'C:/work/apps/shell/target/stage'],
    ['through a parent folder', 'C:\\work\\apps\\web\\..\\shell\\target\\stage'],
    ['in other letter case', 'c:\\Work\\Apps\\shell\\TARGET\\stage'],
  ])("when the stage's folder is given %s", (_name, stageFolder) => {
    expect(check(LINES, { stageFolder })).toEqual([]);
  });

  test('when a source is written through a parent folder with forward slashes', () => {
    const source = 'C:/work/apps/web/../shell/target/stage/runtime/node.exe';
    expect(check(replaced(NODE_LINE, installLine('runtime\\node.exe', source)))).toEqual([]);
  });
});

test.each<[string, string[], string[]]>([
  [
    'one from another folder',
    replaced(NODE_LINE, installLine('runtime\\node.exe', 'C:\\old\\runtime\\node.exe')),
    ['file_source'],
  ],
  [
    'one without its drive',
    replaced(NODE_LINE, installLine('runtime\\node.exe', 'target\\stage\\runtime\\node.exe')),
    ['file_source'],
  ],
  ['one not installed', replaced(NODE_LINE), ['not_installed']],
  ['one not removed', replaced(REMOVE_NODE_LINE), ['not_removed']],
  ['one installed twice', after(NODE_LINE, NODE_LINE), ['installed_twice']],
  [
    'one more than the stage holds',
    after(NODE_LINE, installLine('runtime\\x.exe')),
    ['not_staged'],
  ],
  [
    'all removed at the install',
    moved(isStagedRemoval, NODE_LINE),
    ['not_removed', 'not_removed', 'not_removed', 'removed_at_install'],
  ],
  ['all installed at the uninstall', moved(isResource, 'Section Uninstall'), ['file_place']],
  ['all installed by a function', moved(isResource, 'Function .onInstSuccess'), ['file_place']],
])("the stage's files: %s", (_name, lines, whats) => {
  expect(whatIsFound(lines)).toEqual(whats);
});

test('a stage taken from another folder is one finding, with the count', () => {
  const [finding, ...others] = check(LINES, { stageFolder: 'C:\\other\\stage' });
  expect(finding?.what).toBe('file_source');
  expect(finding?.detail).toContain('3');
  expect(others).toEqual([]);
});

test("a file put outside the program's folder is not one of the stage's", () => {
  expect(whatIsFound(after(NODE_LINE, installLine('..\\x.exe')))).toContain('not_staged');
});

test('a staged path the bundler writes otherwise is told as not compared', () => {
  const stage = stageOf([...PATHS, 'runtime/a$b']);
  expect(whatIsFound(LINES, { stage })).toEqual(['path_not_compared']);
});

test.each<[string, string[]]>([
  ['another folder', replaced(OUT_PATH_LINE, 'SetOutPath "$TEMP"')],
  ['a second one after the files', after(NODE_LINE, 'SetOutPath $INSTDIR\\runtime')],
  ['the one after the files', moved((line) => line === OUT_PATH_LINE, LAST_FILE_LINE)],
  ['the files before it', moved(isResource, 'Section Install')],
  ['the one in another section', moved((line) => line === OUT_PATH_LINE, 'Section WebView2')],
])('the folder the files go to: %s', (_name, lines) => {
  expect(whatIsFound(lines)).toEqual(['out_path']);
});

test.each<[string, string, string]>([
  ['a folder with all below it', 'File /r "C:\\x\\*"', 'file_line'],
  ['a file for the setup itself', 'ReserveFile "C:\\x"', 'file_line'],
  ['the word in upper case', NODE_LINE.replace('File', 'FILE'), 'file_line'],
  ['a block comment', '/* a note */', 'block_comment'],
  ['a continued line', 'StrCpy $0 \\', 'continued_line'],
])('one more line that is not read: %s', (_name, line, what) => {
  expect(whatIsFound(after(NODE_LINE, line))).toEqual([what]);
});

test.each<[string, string[]]>([
  ['the first left out', withBlocks((_first, second) => [[], second])],
  [
    'a line changed',
    withBlocks((first, second) => [
      first.map((line) => line.replace('PassiveMode 1', 'PassiveMode 0')),
      second,
    ]),
  ],
  ['one twice', withBlocks((first, second) => [[...first, ...first], second])],
  ['in the other order', withBlocks((first, second) => [second, first])],
])('our blocks are to stand as in the template: %s', (_name, lines) => {
  expect(whatIsFound(lines)).toEqual(['block_missing']);
});

test.each<[string, string[]]>([
  ['one more', [...LINES, 'Section Extra', 'SectionEnd']],
  ['an end more', [...LINES, 'SectionEnd']],
  ['a name written otherwise', replaced('Section Install', 'Section "Install"')],
])("the sections are to be the template's: %s", (_name, lines) => {
  expect(whatIsFound(lines)).toContain('sections');
});

test.each([
  ['of another folder', '!include "C:\\other\\English.nsh"'],
  ["of a hook in the script's folder", `!include "${SCRIPT_FOLDER}\\hook.nsh"`],
  ['without a folder', '!include "English.nsh"'],
  ['that may be missing', LANGUAGE_LINE.replace('!include', '!include /NONFATAL')],
  ['in upper case', LANGUAGE_LINE.replace('!include', '!INCLUDE')],
  ['without quotes', LANGUAGE_LINE.replaceAll('"', '')],
  ['of a subfolder', `!include "${SCRIPT_FOLDER}\\more\\English.nsh"`],
  ['that the bundler was to fill in', '!include "{{installer_hooks}}"'],
])('an included script %s is refused', (_name, line) => {
  expect(whatIsFound(after(LANGUAGE_LINE, line))).toEqual(['include_line']);
});

test.each<[string, string[]]>([
  ['the whole machine', replaced(MODE_LINE, '!define INSTALLMODE "perMachine"')],
  ['set again later', after(MODE_LINE, '!define /redef INSTALLMODE "perMachine"')],
  ['not set', replaced(MODE_LINE)],
  ['set twice', after(MODE_LINE, MODE_LINE)],
  ['taken back later', after(MODE_LINE, '!undef INSTALLMODE')],
])('the setup is for one user: %s', (_name, lines) => {
  expect(whatIsFound(lines)).toEqual(['install_mode']);
});

test.each<[string, string[]]>([
  ['allowed', replaced(DOWNGRADES_LINE, '!define ALLOWDOWNGRADES "true"')],
  ['allowed again later', after(DOWNGRADES_LINE, '!define /redef ALLOWDOWNGRADES "true"')],
  ['not set', replaced(DOWNGRADES_LINE)],
])('no older version goes over a newer one: %s', (_name, lines) => {
  expect(whatIsFound(lines)).toEqual(['downgrades']);
});

test.each<[string, string[]]>([
  ['not installed', replaced(PROGRAM_LINE)],
  ['installed twice', after(PROGRAM_LINE, PROGRAM_LINE)],
  ['installed at the uninstall', moved((line) => line === PROGRAM_LINE, 'Section Uninstall')],
])('the program itself: %s', (_name, lines) => {
  expect(whatIsFound(lines)).toEqual(['main_program']);
});

test.each<[string, string[]]>([
  ['another file', replaced(SOURCE_LINE, SOURCE_LINE.replace('mythori-shell', 'other'))],
  ['without its drive', replaced(SOURCE_LINE, SOURCE_LINE.replace('C:\\work\\', ''))],
  ['not named', replaced(SOURCE_LINE)],
  ['named again later', after(SOURCE_LINE, '!define /redef MAINBINARYSRCPATH "C:\\x.exe"')],
])('the program is the one the build made: %s', (_name, lines) => {
  expect(whatIsFound(lines)).toEqual(['main_source']);
});
