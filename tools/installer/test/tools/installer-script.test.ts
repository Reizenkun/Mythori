import { readFile } from 'node:fs/promises';
import { describe, expect, test } from 'vitest';
import { checkInstallerScript, SETUP_LANGUAGES } from '../../src/tools/installer-script.ts';
import { BLOCK_BEGIN, BLOCK_END } from '../../src/tools/template.ts';
import type { Finding, ScriptEvidence } from '../../src/types/installer.ts';
import type { StageReport } from '../../src/types/stage.ts';
import { filledTemplate } from '../filled-template.ts';

const TEMPLATE_FILE = new URL('../../../../apps/shell/installer/installer.nsi', import.meta.url);
const TEMPLATE = await readFile(TEMPLATE_FILE, 'utf8');
const SETTINGS_FILE = new URL('../../../../apps/shell/tauri.installer.conf.json', import.meta.url);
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
const QUESTION_LINE = '!define DISPLAYLANGUAGESELECTOR "false"';
const SOURCE_LINE = `!define MAINBINARYSRCPATH "${PROGRAM_FILE}"`;
const LANGUAGE_LINE = `!include "${SCRIPT_FOLDER}\\English.nsh"`;
const ENGLISH = '!insertmacro MUI_LANGUAGE "English"';
const RUSSIAN = '!insertmacro MUI_LANGUAGE "Russian"';
const SIMP_CHINESE = '!insertmacro MUI_LANGUAGE "SimpChinese"';
const KOREAN = '!insertmacro MUI_LANGUAGE "Korean"';
const LANGUAGES = [ENGLISH, RUSSIAN, SIMP_CHINESE, KOREAN];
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

/** Where each of our blocks begins and how many lines it has, its marks counted. */
const BLOCKS = [...LINES.keys()]
  .filter((index) => LINES[index]?.trim() === BLOCK_BEGIN)
  .map((begin) => ({
    begin,
    length: LINES.slice(begin).findIndex((line) => line.trim() === BLOCK_END) + 1,
  }));

/**
 * Our six blocks, each as its lines: the texts, the passive start, the box, the opening, and in the
 * uninstaller the stored language and the end of what is left out.
 */
type OwnBlocks = [
  strings: string[],
  passive: string[],
  box: string[],
  open: string[],
  stored: string[],
  leftOutEnd: string[],
];

/** The script with our blocks, each given as its lines, put in place of the ones it has. */
function withBlocks(change: (...blocks: OwnBlocks) => OwnBlocks): string[] {
  if (BLOCKS.length !== 6) {
    throw new Error('the filled template does not hold six blocks');
  }
  const blocks = BLOCKS.map(({ begin, length }) => LINES.slice(begin, begin + length));
  const changed = change(...(blocks as OwnBlocks));
  // From the last to the first, so that the places of those before it stay.
  return BLOCKS.reduceRight(
    (lines, { begin, length }, index) => lines.toSpliced(begin, length, ...(changed[index] ?? [])),
    LINES,
  );
}

/** The script with these lines in place of the four that name its languages. */
function withLanguages(...lines: string[]): string[] {
  const place = placeOf(ENGLISH);
  if (LINES.slice(place, place + LANGUAGES.length).join() !== LANGUAGES.join()) {
    throw new Error('the filled template does not name the four languages one after another');
  }
  return LINES.toSpliced(place, LANGUAGES.length, ...lines);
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

// Where a block stands in the script is not compared by this check: the template's test holds each
// block's place.
test.each<[string, string[]]>([
  ['the passive one left out', withBlocks((strings, _passive, ...rest) => [strings, [], ...rest])],
  [
    'a line changed',
    withBlocks((strings, passive, ...rest) => [
      strings,
      passive.map((line) => line.replace('PassiveMode 1', 'PassiveMode 0')),
      ...rest,
    ]),
  ],
  [
    'one twice',
    withBlocks((strings, passive, ...rest) => [strings, [...passive, ...passive], ...rest]),
  ],
  [
    'in another order',
    withBlocks((strings, passive, box, open, ...rest) => [strings, open, box, passive, ...rest]),
  ],
  [
    'the box left out',
    withBlocks((strings, passive, _box, ...rest) => [strings, passive, [], ...rest]),
  ],
  [
    'the box without the end of the setup',
    withBlocks((strings, passive, box, ...rest) => [
      strings,
      passive,
      box.filter((line) => line.trim() !== 'Abort'),
      ...rest,
    ]),
  ],
  ['the texts left out', withBlocks((_strings, ...rest) => [[], ...rest])],
  [
    'a word of the texts changed',
    withBlocks((strings, ...rest) => [
      strings.map((line) => line.replace('Mythori', 'It')),
      ...rest,
    ]),
  ],
  [
    'the stored language left out',
    withBlocks((strings, passive, box, open, _stored, end) => [
      strings,
      passive,
      box,
      open,
      [],
      end,
    ]),
  ],
  [
    'the last one left out',
    withBlocks((strings, passive, box, open, stored) => [strings, passive, box, open, stored, []]),
  ],
  [
    'the question no longer left out',
    withBlocks((strings, passive, box, open, stored, end) => [
      strings,
      passive,
      box,
      open,
      stored.map((line) => line.replace('!if 0', '!if 1')),
      end,
    ]),
  ],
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

test.each<[string, string[]]>([
  ['as the bundler writes them', LANGUAGES],
  ['indented, with a carriage return', LANGUAGES.map((line) => `  ${line}\r`)],
  ['beside one more in a comment', [...LANGUAGES, '; !insertmacro MUI_LANGUAGE "Japanese"']],
])('the four languages of the setup are clean: %s', (_name, lines) => {
  expect(check(withLanguages(...lines))).toEqual([]);
});

test.each<[string, string[]]>([
  ['English alone', [ENGLISH]],
  ['none', []],
  ['one left out', [ENGLISH, SIMP_CHINESE, KOREAN]],
  ['a fifth', [...LANGUAGES, '!insertmacro MUI_LANGUAGE "Japanese"']],
  ['another one first', [RUSSIAN, ENGLISH, SIMP_CHINESE, KOREAN]],
  ['one twice', [...LANGUAGES, KOREAN]],
  ['a name without quotes', LANGUAGES.with(3, '!insertmacro MUI_LANGUAGE Korean')],
  ['a name in single quotes', LANGUAGES.with(3, "!insertmacro MUI_LANGUAGE 'Korean'")],
  ['a name in lower case', LANGUAGES.with(3, '!insertmacro MUI_LANGUAGE "korean"')],
  ['a comment after a name', LANGUAGES.with(3, `${KOREAN} ; a note`)],
  ['a fifth in other letters', [...LANGUAGES, '!INSERTMACRO mui_language "Japanese"']],
  ['a fifth by a quoted macro', [...LANGUAGES, '!insertmacro "MUI_LANGUAGE" "Japanese"']],
  ['a fifth after a tab', [...LANGUAGES, '!insertmacro\tMUI_LANGUAGE "Japanese"']],
  ['a fifth after two blanks', [...LANGUAGES, '!insertmacro  MUI_LANGUAGE "Japanese"']],
])('the languages of the setup are the four, English first: %s', (_name, lines) => {
  expect(whatIsFound(withLanguages(...lines))).toEqual(['languages']);
});

test('a language added by another macro is not seen by this check', () => {
  // Such a line can come from the template, which its hash holds, or from a language file named as
  // one of the bundler's own, which no check reads.
  const lines = [...LANGUAGES, '!insertmacro MUI_LANGUAGEEX "Japanese"'];
  expect(check(withLanguages(...lines))).toEqual([]);
});

test('the finding on the languages names the lines it found', () => {
  const [one] = check(withLanguages(ENGLISH, KOREAN));
  expect(one?.detail).toContain('English, Russian, SimpChinese, Korean, in this order');
  expect(one?.detail).toContain(`found: ${ENGLISH}, ${KOREAN}`);
  const [none] = check(withLanguages());
  expect(none?.detail).toContain('found: none');
});

test('the settings name the four languages and leave the question for one off', async () => {
  const settings = JSON.parse(await readFile(SETTINGS_FILE, 'utf8'));
  expect(settings.bundle.windows.nsis.languages).toEqual(SETUP_LANGUAGES);
  expect(settings.bundle.windows.nsis).not.toHaveProperty('displayLanguageSelector');
});

test("the bundler's language files of the four languages are known", () => {
  const files = ['English', 'Russian', 'SimpChinese', 'Korean'].map(
    (name) => `!include "${SCRIPT_FOLDER}\\${name}.nsh"`,
  );
  const place = placeOf(LANGUAGE_LINE);
  expect(LINES.slice(place, place + files.length)).toEqual(files);
  expect(check(LINES)).toEqual([]);
});

test.each([
  ['of another folder', '!include "C:\\other\\English.nsh"'],
  ["of a hook in the script's folder", `!include "${SCRIPT_FOLDER}\\hook.nsh"`],
  ['of a fifth language', `!include "${SCRIPT_FOLDER}\\Japanese.nsh"`],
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
  ['asked', replaced(QUESTION_LINE, '!define DISPLAYLANGUAGESELECTOR "true"')],
  ['not set', replaced(QUESTION_LINE)],
  ['set twice', after(QUESTION_LINE, QUESTION_LINE)],
])('the setup does not ask for the language: %s', (_name, lines) => {
  expect(whatIsFound(lines)).toEqual(['language_question']);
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
