import { win32 } from 'node:path';
import type { Finding, ScriptEvidence } from '../types/installer.ts';
import type { StageReport } from '../types/stage.ts';
import { blocksOf } from './template.ts';

/** The language files the setup has, as the bundler names them. */
const LANGUAGE_FILES = ['English.nsh'];

const INSTALL_SECTION = 'Section Install';
const UNINSTALL_SECTION = 'Section Uninstall';
const PROGRAM_LINE = /^File "\$\{MAINBINARYSRCPATH\}"$/;
const RESOURCE_LINE = /^File \/a "\/oname=([^"]+)" "([^"]*)"$/;
const REMOVAL_LINE = /^Delete "\$INSTDIR\\([^"]+)"$/;
const INCLUDE_LINE = /^!include "([^"]*)"$/;
const PROGRAM_SOURCE_LINE = /^!define MAINBINARYSRCPATH "([^"]*)"$/;
const OUT_PATH_LINE = 'SetOutPath $INSTDIR';

/** What the bundler fills in from the settings, each by one line that must read as here. */
const SETTINGS = [
  {
    what: 'install_mode',
    meaning: 'the install mode',
    name: 'installmode',
    line: '!define INSTALLMODE "currentUser"',
  },
  {
    what: 'downgrades',
    meaning: 'the refusal of an older version over a newer one',
    name: 'allowdowngrades',
    line: '!define ALLOWDOWNGRADES "false"',
  },
] as const;

const FILE_WORDS = ['file', 'reservefile'];
const SECTION_WORDS = ['section', 'sectionend'];
const DEFINE_WORDS = ['!define', '!undef'];
const WORD_END = /[ \t]/;
const DRIVE = /^[A-Za-z]:[\\/]/;
/** What the bundler fills in; a line of the template without it stands in the script as it is. */
const PLACEHOLDER = '{{';
// The bundler writes these with a "$" before them, so such a path stands in the script otherwise.
const SPECIAL_CHARACTER = /["$`]/;

interface ScriptLine {
  /** Its number, counted from 1. */
  at: number;
  text: string;
  /** Its first word, in lower case: NSIS takes a word in any case of letters. */
  word: string;
  /** The line that began the section it stands in, or null outside any. */
  section: string | null;
}

/** A line that installs one file. */
interface Resource {
  line: ScriptLine;
  /** Its place below the program's folder. */
  target: string;
  source: string;
}

function linesOf(text: string): ScriptLine[] {
  const lines: ScriptLine[] = [];
  let section: string | null = null;
  for (const [index, line] of text.split('\n').entries()) {
    // trim also drops the byte order mark the bundler begins the script with, and the CR of its ends.
    const trimmed = line.trim();
    const [first = ''] = trimmed.split(WORD_END, 1);
    const word = first.toLowerCase();
    if (word === 'section') {
      section = trimmed;
    }
    lines.push({ at: index + 1, text: trimmed, word, section });
    if (word === 'sectionend') {
      section = null;
    }
  }
  return lines;
}

/** Whether both are the same full path; a path that does not begin with a drive is no other's. */
function isSamePath(left: string, right: string): boolean {
  if (!DRIVE.test(left) || !DRIVE.test(right)) {
    return false;
  }
  return win32.resolve(left).toLowerCase() === win32.resolve(right).toLowerCase();
}

/** One finding for all lines with the same fault, or none when there is no such line. */
function sharedFinding(what: string, fault: string, lines: readonly ScriptLine[]): Finding[] {
  const [first] = lines;
  if (first === undefined) {
    return [];
  }
  const detail = `${fault}: ${lines.length}, the first at line ${first.at}: ${first.text}`;
  return [{ what, detail }];
}

/** The forms that make a line mean something else than it says by itself. */
function joinedLineFindings(lines: readonly ScriptLine[]): Finding[] {
  const findings: Finding[] = [];
  for (const { at, text } of lines) {
    if (text.includes('/*')) {
      findings.push({ what: 'block_comment', detail: `line ${at} holds /*` });
    }
    if (text.endsWith('\\')) {
      findings.push({ what: 'continued_line', detail: `line ${at} ends with \\` });
    }
  }
  return findings;
}

function blockFindings(scriptText: string, templateText: string): Finding[] {
  if (JSON.stringify(blocksOf(scriptText)) === JSON.stringify(blocksOf(templateText))) {
    return [];
  }
  const detail =
    'the script does not hold our blocks as the template does, in order and line by line';
  return [{ what: 'block_missing', detail }];
}

function sectionFindings(
  lines: readonly ScriptLine[],
  templateLines: readonly ScriptLine[],
): Finding[] {
  const sectionsOf = (all: readonly ScriptLine[]): string =>
    all
      .filter(({ word }) => SECTION_WORDS.includes(word))
      .map(({ text }) => text)
      .join(', ');
  const found = sectionsOf(lines);
  const expected = sectionsOf(templateLines);
  if (found === expected) {
    return [];
  }
  return [
    { what: 'sections', detail: `the sections are ${found}; the template's are ${expected}` },
  ];
}

function includeFindings(
  lines: readonly ScriptLine[],
  ownLines: ReadonlySet<string>,
  scriptFolder: string,
): Finding[] {
  const languageFiles = LANGUAGE_FILES.map((name) => win32.join(scriptFolder, name));
  const findings: Finding[] = [];
  for (const { at, text, word } of lines) {
    if (word !== '!include' || ownLines.has(text)) {
      continue;
    }
    const path = INCLUDE_LINE.exec(text)?.[1];
    const isLanguageFile =
      path !== undefined && languageFiles.some((languageFile) => isSamePath(path, languageFile));
    if (!isLanguageFile) {
      const detail = `line ${at} includes a script the template does not: ${text}`;
      findings.push({ what: 'include_line', detail });
    }
  }
  return findings;
}

function filesIn(
  lines: readonly ScriptLine[],
  ownLines: ReadonlySet<string>,
): { resources: Resource[]; findings: Finding[] } {
  const resources: Resource[] = [];
  const findings: Finding[] = [];
  for (const line of lines) {
    if (!FILE_WORDS.includes(line.word)) {
      continue;
    }
    const [, target, source] = RESOURCE_LINE.exec(line.text) ?? [];
    if (target !== undefined && source !== undefined) {
      resources.push({ line, target, source });
      continue;
    }
    if (!ownLines.has(line.text)) {
      const detail = `line ${line.at} installs a file in a form this check does not read: ${line.text}`;
      findings.push({ what: 'file_line', detail });
    }
  }
  return { resources, findings };
}

function definitionsOf(lines: readonly ScriptLine[], name: string): ScriptLine[] {
  return lines.filter(
    ({ word, text }) => DEFINE_WORDS.includes(word) && text.toLowerCase().includes(name),
  );
}

function textsOf(lines: readonly ScriptLine[]): string {
  return lines.length === 0 ? 'none' : lines.map(({ text }) => text).join(', ');
}

function programFindings(lines: readonly ScriptLine[], programFile: string): Finding[] {
  const findings: Finding[] = [];
  const programLines = lines.filter(({ text }) => PROGRAM_LINE.test(text));
  const [programLine] = programLines;
  if (programLines.length !== 1 || programLine?.section !== INSTALL_SECTION) {
    const places = programLines.map(({ at }) => at).join(', ');
    const detail = `the program itself is to be installed by one line inside "${INSTALL_SECTION}"; lines found: ${places || 'none'}`;
    findings.push({ what: 'main_program', detail });
  }
  const sources = definitionsOf(lines, 'mainbinarysrcpath');
  const [source] = sources;
  const path = PROGRAM_SOURCE_LINE.exec(source?.text ?? '')?.[1];
  if (sources.length !== 1 || path === undefined || !isSamePath(path, programFile)) {
    const detail = `the program is to be ${programFile}, named by one line; found: ${textsOf(sources)}`;
    findings.push({ what: 'main_source', detail });
  }
  return findings;
}

function settingFindings(lines: readonly ScriptLine[], ownLines: ReadonlySet<string>): Finding[] {
  const findings: Finding[] = [];
  for (const { what, meaning, name, line } of SETTINGS) {
    const found = definitionsOf(lines, name).filter(({ text }) => !ownLines.has(text));
    if (found.length !== 1 || found[0]?.text !== line) {
      const detail = `${meaning} is to be set by one line, ${line}; found: ${textsOf(found)}`;
      findings.push({ what, detail });
    }
  }
  return findings;
}

/** A file goes to the folder set last before it, so the one setting must come before every file. */
function outPathFindings(lines: readonly ScriptLine[], resources: readonly Resource[]): Finding[] {
  const settings = lines.filter(({ word }) => word === 'setoutpath');
  const [setting] = settings;
  const program = lines.find(({ text }) => PROGRAM_LINE.test(text));
  const firstFile = Math.min(program?.at ?? Infinity, resources[0]?.line.at ?? Infinity);
  const isInPlace =
    settings.length === 1 &&
    setting?.text === OUT_PATH_LINE &&
    setting.section === INSTALL_SECTION &&
    setting.at < firstFile;
  if (isInPlace) {
    return [];
  }
  const detail = `one line, ${OUT_PATH_LINE}, is to stand inside "${INSTALL_SECTION}" before every file; found: ${textsOf(settings)}`;
  return [{ what: 'out_path', detail }];
}

function resourceFindings(resources: readonly Resource[], stageFolder: string): Finding[] {
  const misplaced = resources.filter(({ line }) => line.section !== INSTALL_SECTION);
  const foreign = resources.filter(
    ({ target, source }) => !isSamePath(source, win32.join(stageFolder, target)),
  );
  return [
    ...sharedFinding(
      'file_place',
      `lines that install a file outside "${INSTALL_SECTION}"`,
      misplaced.map(({ line }) => line),
    ),
    ...sharedFinding(
      'file_source',
      `files not taken from their place in ${stageFolder}`,
      foreign.map(({ line }) => line),
    ),
  ];
}

/** The lines that remove a staged file, by whether they stand in the uninstall section. */
function removalsOf(
  lines: readonly ScriptLine[],
  staged: ReadonlySet<string>,
): { removed: Set<string>; elsewhere: ScriptLine[] } {
  const removed = new Set<string>();
  const elsewhere: ScriptLine[] = [];
  for (const line of lines) {
    const place = REMOVAL_LINE.exec(line.text)?.[1];
    if (place === undefined || !staged.has(place)) {
      continue;
    }
    if (line.section === UNINSTALL_SECTION) {
      removed.add(place);
    } else {
      elsewhere.push(line);
    }
  }
  return { removed, elsewhere };
}

function stageFindings(
  stage: StageReport,
  resources: readonly Resource[],
  lines: readonly ScriptLine[],
): Finding[] {
  const counts = new Map<string, number>();
  for (const { target } of resources) {
    counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  const placeOf = (path: string): string => path.replaceAll('/', '\\');
  const staged = new Set(stage.files.map(({ path }) => placeOf(path)));
  const { removed, elsewhere } = removalsOf(lines, staged);
  const findings = sharedFinding(
    'removed_at_install',
    `lines that remove a staged file outside "${UNINSTALL_SECTION}"`,
    elsewhere,
  );
  for (const { path } of stage.files) {
    if (SPECIAL_CHARACTER.test(path)) {
      findings.push({ what: 'path_not_compared', detail: path });
      continue;
    }
    if (!counts.has(placeOf(path))) {
      findings.push({ what: 'not_installed', detail: path });
    }
    if (!removed.has(placeOf(path))) {
      findings.push({ what: 'not_removed', detail: path });
    }
  }
  for (const [target, count] of counts) {
    if (!staged.has(target)) {
      findings.push({ what: 'not_staged', detail: target });
    }
    if (count > 1) {
      findings.push({ what: 'installed_twice', detail: `${target}: ${count} lines` });
    }
  }
  return findings;
}

/**
 * What keeps the generated script from being the repository's template filled in for this stage:
 * our blocks as the template holds them, its sections, every staged file installed once, inside
 * the install section, from the stage's own folder to its place below the program's folder, and
 * removed again inside the uninstall section; the program the build made; one user; no older
 * version over a newer one.
 *
 * It reads lines, not NSIS. Not seen: an instruction after a label or written in quotes, a branch
 * never taken, an instruction that removes or copies files or asks for rights (`RMDir`, a `Delete`
 * of another form, `CopyFiles`, `RequestExecutionLevel`), a value changed by `!searchreplace`, and
 * what a macro, a plugin or a script of the bundler's own does. Such a line can come from the
 * template outside our blocks, which checkTemplate holds by its hash, or from our blocks, which it
 * holds by theirs; the bundler's own scripts and plugins are those of the template's release,
 * which the build checks before it builds. A script the settings name, such as a hook or a
 * language file of another name, is an included line here and is refused. One is not: a language
 * file of the settings named like the bundler's own, `English.nsh`, takes its place in the
 * script's folder and is included by the same line.
 */
export function checkInstallerScript(evidence: ScriptEvidence): Finding[] {
  const { scriptText, scriptFolder, templateText, stage, stageFolder, programFile } = evidence;
  const lines = linesOf(scriptText);
  const templateLines = linesOf(templateText);
  const ownLines = new Set(
    templateLines.map(({ text }) => text).filter((text) => !text.includes(PLACEHOLDER)),
  );
  const { resources, findings } = filesIn(lines, ownLines);
  return [
    ...joinedLineFindings(lines),
    ...blockFindings(scriptText, templateText),
    ...sectionFindings(lines, templateLines),
    ...includeFindings(lines, ownLines, scriptFolder),
    ...findings,
    ...programFindings(lines, programFile),
    ...resourceFindings(resources, stageFolder),
    ...outPathFindings(lines, resources),
    ...settingFindings(lines, ownLines),
    ...stageFindings(stage, resources, lines),
  ];
}
