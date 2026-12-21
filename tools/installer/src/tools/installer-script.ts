import type { Finding } from '../types/installer.ts';
import type { StageReport } from '../types/stage.ts';

// The two forms in which the bundler's template writes a line that installs a file.
const PROGRAM_LINE = /^File "\$\{MAINBINARYSRCPATH\}"$/;
const STAGED_FILE_LINE = /^File \/a "\/oname=([^"]+)" "[^"]*"$/;
const REMOVAL_LINE = /^Delete "\$INSTDIR\\([^"]+)"$/;
const MODE_LINE = '!define INSTALLMODE "currentUser"';

const FILE_WORDS = ['file', 'reservefile'];
const DEFINE_WORD = '!define';
const MODE_WORD = 'installmode';
const WORD_GAP = /[ \t]+/;
// The bundler writes these with a "$" before them, so such a path stands in the script otherwise.
const SPECIAL_CHARACTER = /["$`]/;

/** The first two words of a line, in lower case: NSIS takes a word in any case of letters. */
function wordsOf(line: string): [string, string] {
  const [first = '', second = ''] = line.split(WORD_GAP, 2);
  return [first.toLowerCase(), second.toLowerCase()];
}

/** The forms that make a line mean something else than it says by itself. */
function joinedLineFindings(lines: readonly string[]): Finding[] {
  const findings: Finding[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.includes('/*')) {
      findings.push({ what: 'block_comment', detail: `line ${index + 1} holds /*` });
    }
    if (line.endsWith('\\')) {
      findings.push({ what: 'continued_line', detail: `line ${index + 1} ends with \\` });
    }
  }
  return findings;
}

/** How many lines install each file, by its place below the program's folder. */
function installedFiles(lines: readonly string[]): {
  targets: Map<string, number>;
  findings: Finding[];
} {
  const targets = new Map<string, number>();
  const findings: Finding[] = [];
  let programLines = 0;
  for (const [index, line] of lines.entries()) {
    const [word] = wordsOf(line);
    if (!FILE_WORDS.includes(word)) {
      continue;
    }
    if (PROGRAM_LINE.test(line)) {
      programLines += 1;
      continue;
    }
    const target = STAGED_FILE_LINE.exec(line)?.[1];
    if (target === undefined) {
      const detail = `line ${index + 1} installs a file in a form this check does not read`;
      findings.push({ what: 'file_form', detail });
      continue;
    }
    targets.set(target, (targets.get(target) ?? 0) + 1);
  }
  if (programLines !== 1) {
    const detail = `lines that install the program itself: ${programLines}, not 1`;
    findings.push({ what: 'main_program', detail });
  }
  return { targets, findings };
}

function removedFiles(lines: readonly string[]): Set<string> {
  const removed = new Set<string>();
  for (const line of lines) {
    const path = REMOVAL_LINE.exec(line)?.[1];
    if (path !== undefined) {
      removed.add(path);
    }
  }
  return removed;
}

function modeFindings(lines: readonly string[]): Finding[] {
  const modes = lines.filter((line) => {
    const [first, second] = wordsOf(line);
    return first === DEFINE_WORD && second === MODE_WORD;
  });
  if (modes.length === 1 && modes[0] === MODE_LINE) {
    return [];
  }
  const found = modes.length === 0 ? 'none' : modes.join(', ');
  const detail = `the install mode is to be set by one line, ${MODE_LINE}; found: ${found}`;
  return [{ what: 'install_mode', detail }];
}

function stageFindings(
  stage: StageReport,
  targets: ReadonlyMap<string, number>,
  removed: ReadonlySet<string>,
): Finding[] {
  const findings: Finding[] = [];
  const staged = new Set<string>();
  for (const { path } of stage.files) {
    const place = path.replaceAll('/', '\\');
    staged.add(place);
    if (SPECIAL_CHARACTER.test(path)) {
      findings.push({ what: 'path_not_compared', detail: path });
      continue;
    }
    if (!targets.has(place)) {
      findings.push({ what: 'not_installed', detail: path });
    }
    if (!removed.has(place)) {
      findings.push({ what: 'not_removed', detail: path });
    }
  }
  for (const [target, count] of targets) {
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
 * What keeps the generated script from installing the stage's files, each once and at its place,
 * beside the program itself, for one user, and from removing them again. A file that a macro, an
 * included script, a plugin or a branch never taken writes is not seen.
 */
export function checkInstallerScript(scriptText: string, stage: StageReport): Finding[] {
  // trim also drops the byte order mark the bundler begins the script with, and the CR of its ends.
  const lines = scriptText.split('\n').map((line) => line.trim());
  const { targets, findings } = installedFiles(lines);
  return [
    ...joinedLineFindings(lines),
    ...findings,
    ...modeFindings(lines),
    ...stageFindings(stage, targets, removedFiles(lines)),
  ];
}
