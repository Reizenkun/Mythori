import { expect, test } from 'vitest';
import { checkInstallerScript } from '../../src/tools/installer-script.ts';
import type { StageReport } from '../../src/types/stage.ts';

const NODE = 'runtime\\node.exe';
const BUNDLE = 'runtime\\backend\\backend.mjs';
const LICENCE = 'licenses\\node.txt';
const TARGETS = [NODE, BUNDLE, LICENCE];
const PATHS = ['runtime/node.exe', 'runtime/backend/backend.mjs', 'licenses/node.txt'];
const MODE_LINE = '!define INSTALLMODE "currentUser"';
const PROGRAM_LINE = `File "$\{MAINBINARYSRCPATH}"`;

interface ScriptParts {
  modes?: string[];
  programs?: string[];
  installed?: string[];
  removed?: string[];
  /** Lines put in after all the others. */
  more?: string[];
}

function stageOf(paths: readonly string[]): StageReport {
  return {
    node: { version: 'v1.2.3', sha256: '' },
    vcLibraries: { folder: '', names: [] },
    files: paths.map((path) => ({ path, bytes: 1 })),
    totalBytes: paths.length,
  };
}

/** A script in the form the bundler writes, which installs and removes TARGETS unless told otherwise. */
function script(parts: ScriptParts = {}): string {
  const {
    modes = [MODE_LINE],
    programs = [PROGRAM_LINE],
    installed = TARGETS,
    removed = TARGETS,
    more = [],
  } = parts;
  const lines = [
    ...modes,
    'Section Install',
    ...programs.map((line) => `  ${line}`),
    ...installed.map((target) => `    File /a "/oname=${target}" "C:\\a stage\\${target}"`),
    'SectionEnd',
    'Section Uninstall',
    ...removed.map((target) => `    Delete "$INSTDIR\\${target}"`),
    'SectionEnd',
    ...more,
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function whatIsFound(parts: ScriptParts, paths = PATHS): string[] {
  return checkInstallerScript(script(parts), stageOf(paths)).map(({ what }) => what);
}

test('a script that installs and removes the whole stage is clean', () => {
  expect(checkInstallerScript(script(), stageOf(PATHS))).toEqual([]);
});

test.each<[string, string, string]>([
  ['the word in lower case', `file /a "/oname=${NODE}" "C:\\x"`, 'file_form'],
  ['a tab after the word', `File\t/a "/oname=${NODE}" "C:\\x"`, 'file_form'],
  ['a folder with all below it', 'File /r "C:\\x"', 'file_form'],
  ['another flag first', `File /nonfatal /a "/oname=${NODE}" "C:\\x"`, 'file_form'],
  ['single quotes', `File /a '/oname=${NODE}' 'C:\\x'`, 'file_form'],
  ['a place without quotes', `File /a /oname=${NODE} "C:\\x"`, 'file_form'],
  ['a comment after the line', `File /a "/oname=${NODE}" "C:\\x" ; a note`, 'file_form'],
  ['the word alone', 'File', 'file_form'],
  ['a file for the setup itself', 'ReserveFile "C:\\x"', 'file_form'],
  ['a continued line', 'StrCpy $0 \\', 'continued_line'],
  ['a continued comment', '; a note \\', 'continued_line'],
  ['a block comment', '/* a note */', 'block_comment'],
])('a form that is not read is a finding: %s', (_name, line, what) => {
  expect(whatIsFound({ more: [line] })).toEqual([what]);
});

test('a word that only begins like the one for a file installs none', () => {
  expect(whatIsFound({ more: ['FileOpen $0 "$INSTDIR\\x" w', 'FileWrite $0 "x"'] })).toEqual([]);
});

test.each<[string, ScriptParts, string[]]>([
  [
    'is not in the script',
    { installed: [NODE, BUNDLE], removed: [NODE, BUNDLE] },
    ['not_installed', 'not_removed'],
  ],
  ['is removed and not installed', { installed: [NODE, BUNDLE] }, ['not_installed']],
  ['is installed and not removed', { removed: [NODE, BUNDLE] }, ['not_removed']],
  ['is installed twice', { installed: [...TARGETS, LICENCE] }, ['installed_twice']],
])('a staged file %s', (_name, parts, whats) => {
  expect(whatIsFound(parts)).toEqual(whats);
});

test('both folders of the stage are compared', () => {
  const findings = checkInstallerScript(script({ installed: [BUNDLE] }), stageOf(PATHS));
  expect(findings).toEqual([
    { what: 'not_installed', detail: 'runtime/node.exe' },
    { what: 'not_installed', detail: 'licenses/node.txt' },
  ]);
});

test('a file the stage does not hold is not to be installed', () => {
  const findings = checkInstallerScript(
    script({ installed: [...TARGETS, 'stage.json'] }),
    stageOf(PATHS),
  );
  expect(findings).toEqual([{ what: 'not_staged', detail: 'stage.json' }]);
});

test.each<[string, string[]]>([
  ['for the whole machine', ['!define INSTALLMODE "perMachine"']],
  ['for either', ['!define INSTALLMODE "both"']],
  ['named nowhere', []],
  ['named twice', [MODE_LINE, MODE_LINE]],
  ['named again in a branch', [MODE_LINE, '!if 0', '  !define INSTALLMODE "both"', '!endif']],
  ['in another case of letters', ['!Define InstallMode "currentUser"']],
  ['named again in another case', [MODE_LINE, '!define installmode "both"']],
  ['after two spaces', ['!define  INSTALLMODE "currentUser"']],
])('an install mode other than the one line for one user: %s', (_name, modes) => {
  expect(whatIsFound({ modes })).toEqual(['install_mode']);
});

test.each<[string, string[]]>([
  ['no line', []],
  ['two lines', [PROGRAM_LINE, PROGRAM_LINE]],
])('the program itself is installed by one line: %s', (_name, programs) => {
  expect(whatIsFound({ programs })).toEqual(['main_program']);
});

test.each(['$', '"', '`'])('a path with %s is told as not compared', (character) => {
  expect(whatIsFound({}, [...PATHS, `runtime/a${character}b`])).toEqual(['path_not_compared']);
});
