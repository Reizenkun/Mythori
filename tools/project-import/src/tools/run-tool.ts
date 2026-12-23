import type { LocalDatabase } from '@mythori/data/database/index.ts';
import { reasonOf } from '@mythori/data/errors/index.ts';
import type { BundleIssue } from '@mythori/data/project-import/index.ts';
import type { EarlierRead } from '@mythori/machine/src/earlier-projects/index.ts';
import {
  countRows,
  listProjects,
  openEarlier,
  readEarlierProject,
  readHeld,
} from '@mythori/machine/src/earlier-projects/index.ts';
import type { RulesByPlace } from '@mythori/shared/types/projects.ts';
import { writeProject } from '../store/write-project.ts';
import { writeRules } from '../store/write-rules.ts';
import { readRulesFile } from '../system/rules-file.ts';
import type {
  FactsWritten,
  NumberRow,
  ProjectWritten,
  ToolEnd,
  ToolRequest,
  ToolSurroundings,
} from '../types/import.ts';
import { readArguments, USAGE } from './arguments.ts';
import { isDifferent } from './numbers.ts';
import { openFolder } from './open-folder.ts';
import { leftText, numbersText, projectsText } from './report.ts';
import { rulesText } from './rules-text.ts';

type ImportRequest = Extract<ToolRequest, { kind: 'import' }>;
type Read = Extract<EarlierRead, { kind: 'read' }>;

/** What is brought in, the rules of its places read already; null when none are given. */
type ImportWork = Pick<ImportRequest, 'file' | 'projectIds'> & { rules: RulesByPlace | null };

interface ProjectEnd {
  /** Whether it is imported whole, with the rules given. */
  isImported: boolean;
  readerEnded: boolean;
}

const DONE: ToolEnd = { exitCode: 0, readerEnded: true };
const FAILED: ToolEnd = { exitCode: 1, readerEnded: true };

const ISSUES_SHOWN = 20;

const STOPPED = 'The import was stopped. A project whose table is not above was not kept.';

const HEADS = {
  imported: 'imported.',
  already_imported:
    'already imported. The names a request to the translator lists were taken from the file again.',
  already_differs:
    'already imported. Its lines in the file are not those it was imported from, and nothing of them was changed.',
  not_kept: 'not imported. Its numbers differ from those of the file, and nothing of it was kept.',
} as const;

const FACTS = 'characters, terms and forms of address';

const FACTS_WORDS: Readonly<Record<FactsWritten['kind'], string>> = {
  imported: `Its ${FACTS} were imported.`,
  already_imported: `Its ${FACTS} were imported before, and nothing of them was changed.`,
  already_differs: `Its ${FACTS} were imported before from other contents of the file, and nothing of them was changed.`,
  not_kept: `Its ${FACTS} were not imported. Their numbers differ from those of the file, and nothing of them was kept.`,
  refused: `Its ${FACTS} were not imported.`,
  failed: `Its ${FACTS} were not imported.`,
};

/** Said of a part the file still holds as it was imported from. */
const WORKED_ON: Readonly<Record<NumberRow['part'], string>> = {
  lines:
    'Its lines in the file are those it was imported from: where their numbers differ, the project was changed in Mythori since.',
  facts: `Its ${FACTS} in the file are those it was imported from: where their numbers differ, they were changed in Mythori since.`,
};

/** Does what the arguments ask for, and says it in words. It throws nothing. */
export async function runTool(args: readonly string[], io: ToolSurroundings): Promise<ToolEnd> {
  const request = readArguments(args, io.baseFolder);
  if (request.kind === 'wrong') {
    io.printFault(`${request.reason}\n${USAGE}`);
    return { exitCode: 2, readerEnded: true };
  }
  try {
    return request.kind === 'list'
      ? await showProjects(request.file, io)
      : await importProjects(request, io);
  } catch (error) {
    io.printFault(reasonOf(error));
    return FAILED;
  }
}

async function showProjects(file: string, io: ToolSurroundings): Promise<ToolEnd> {
  const held = await readHeld(file, io.signal);
  if (held.kind === 'refused') {
    io.printFault(held.detail);
    return FAILED;
  }
  const opened = openEarlier(held.bytes);
  if (opened.kind === 'refused') {
    io.printFault(opened.detail);
    return FAILED;
  }
  const { database } = opened;
  try {
    const projects = listProjects(database).map(({ id, name }) => {
      return { id, name, lines: countRows(database, id).lines };
    });
    io.print(projectsText(projects));
    return DONE;
  } finally {
    database.close();
  }
}

async function importProjects(request: ImportRequest, io: ToolSurroundings): Promise<ToolEnd> {
  const { rulesFile, file, projectIds } = request;
  // Before anything is made or opened: a wrong file of rules leaves all as it was.
  const given = rulesFile === null ? null : await readRulesFile(rulesFile);
  if (given?.kind === 'refused') {
    io.printFault(given.reason);
    return FAILED;
  }
  const work = { file, projectIds, rules: given?.rules ?? null };
  if (io.signal.aborted) {
    io.printFault(STOPPED);
    return FAILED;
  }
  const folder = await openFolder(request.folder);
  if (folder.kind === 'refused') {
    io.printFault(folder.reason);
    return FAILED;
  }
  const { database } = folder;
  // A stop closes the database under the import, which ends its transaction. The close runs once:
  // the one below is the same, and tells how it failed.
  const closeUnderImport = (): void => {
    database.close().catch(() => {});
  };
  let end = FAILED;
  try {
    io.signal.addEventListener('abort', closeUnderImport);
    end = await importEach(database, work, io);
  } catch (error) {
    io.printFault(reasonOf(error));
  }
  io.signal.removeEventListener('abort', closeUnderImport);
  try {
    await database.close();
    return end;
  } catch (error) {
    io.printFault(`The database was not closed in order: ${reasonOf(error)}`);
    return { ...end, exitCode: 1 };
  }
}

async function importEach(
  database: LocalDatabase,
  { file, projectIds, rules }: ImportWork,
  io: ToolSurroundings,
): Promise<ToolEnd> {
  let isEveryImported = true;
  for (const projectId of projectIds) {
    // A stop that came before it is told by the reading, which then does not begin.
    const { isImported, readerEnded } = await importOne(database, { file, projectId, rules }, io);
    isEveryImported &&= isImported;
    if (io.signal.aborted) {
      io.printFault(STOPPED);
    }
    if (io.signal.aborted || !readerEnded) {
      return { exitCode: 1, readerEnded };
    }
  }
  return isEveryImported ? DONE : FAILED;
}

/** Imports one project and says what became of it. */
async function importOne(
  { db, account }: LocalDatabase,
  { file, projectId, rules }: Omit<ImportWork, 'projectIds'> & { projectId: string },
  io: ToolSurroundings,
): Promise<ProjectEnd> {
  const read = await readEarlierProject(file, projectId, { signal: io.signal });
  const { readerEnded } = read;
  if (read.kind === 'refused') {
    io.printFault(`Project ${projectId}: not imported: ${read.detail}.`);
    return { isImported: false, readerEnded };
  }
  if (io.signal.aborted) {
    return { isImported: false, readerEnded };
  }
  try {
    const written = await writeProject(db, account, read);
    const isWhole = tellWritten({ projectId, read, written }, io);
    const isRuled = await writeGivenRules(db, { projectId, read, written, rules }, io);
    return { isImported: isWhole && isRuled, readerEnded };
  } catch (error) {
    io.printFault(`Project ${projectId}: not imported: ${reasonOf(error)}`);
    return { isImported: false, readerEnded };
  }
}

interface RuledProject {
  /** The project's id in the file. */
  projectId: string;
  read: Read;
  written: ProjectWritten;
  rules: RulesByPlace | null;
}

/**
 * Gives a project that stands in the database the rules of its places, and says what they name;
 * whether nothing of them is missing. They are the project's own, so they are given whatever
 * became of its facts, and to one that was imported before. It throws nothing.
 */
async function writeGivenRules(
  db: LocalDatabase['db'],
  { projectId, read, written, rules }: RuledProject,
  io: ToolSurroundings,
): Promise<boolean> {
  const isMissing = written.kind === 'refused' || written.kind === 'not_kept';
  if (rules === null || isMissing) {
    return true;
  }
  const notWritten = `Project ${projectId}: the rules of its places were not written`;
  if (io.signal.aborted) {
    io.printFault(`${notWritten}: the tool was stopped.`);
    return false;
  }
  try {
    const outcome = await writeRules(db, written.projectId, rules);
    if (outcome.kind === 'refused') {
      io.printFault(
        `${notWritten}. Not among its places: ${quoted(outcome.names)}. Its places: ${quoted(outcome.places)}.`,
      );
      return false;
    }
    const head = `Project ${projectId}: the rules were written of these places: ${quoted(Object.keys(rules))}.`;
    io.print([head, rulesText(read.bundle.project.kind, outcome.counts)].join('\n'));
    return true;
  } catch (error) {
    io.printFault(`${notWritten}: ${reasonOf(error)}`);
    return false;
  }
}

function quoted(names: readonly string[]): string {
  return names.length === 0 ? 'none' : names.map((name) => `"${name}"`).join(', ');
}

/** Says what became of a project read; whether no part of it was refused, failed or not kept. */
function tellWritten(
  { projectId, read, written }: { projectId: string; read: Read; written: ProjectWritten },
  io: ToolSurroundings,
): boolean {
  if (written.kind === 'refused') {
    const { issues } = written;
    io.printFault(
      `Project ${projectId}: not imported. What was read of it does not hold together, in ${issues.length} places:\n${issuesText(issues)}`,
    );
    return false;
  }
  if (written.kind === 'not_kept') {
    const { rows } = written;
    io.print(
      [`Project ${projectId}: ${HEADS.not_kept}`, numbersText(rows), leftText(read)].join('\n'),
    );
    return false;
  }
  const { kind, rows, digests, facts } = written;
  io.print(
    [
      `Project ${projectId}: ${HEADS[kind]}`,
      FACTS_WORDS[facts.kind],
      numbersText(rows),
      ...workedOnTexts(rows, { lines: kind, facts: facts.kind }),
      leftText(read),
      `The digests of what was read: lines ${digests.lines}, ${FACTS} ${digests.facts}.`,
    ].join('\n'),
  );
  return tellFactsFault(projectId, facts, io);
}

/** Says of each part that was imported before why its numbers are no longer those of the file. */
function workedOnTexts(
  rows: readonly NumberRow[],
  became: Readonly<Record<NumberRow['part'], string>>,
): string[] {
  const isWorkedOn = (part: NumberRow['part']) =>
    became[part] === 'already_imported' &&
    rows.some((row) => row.part === part && isDifferent(row));
  return (['lines', 'facts'] as const).filter(isWorkedOn).map((part) => WORKED_ON[part]);
}

/** Says why the facts of a project are not in the database when they are not; whether they are. */
function tellFactsFault(projectId: string, facts: FactsWritten, io: ToolSurroundings): boolean {
  const head = `Project ${projectId}: its ${FACTS} were not imported`;
  switch (facts.kind) {
    case 'imported':
    case 'already_imported':
    case 'already_differs':
      return true;
    case 'not_kept':
      return false;
    case 'refused':
      io.printFault(`${head}. What stands in the way:\n${issuesText(facts.issues)}`);
      return false;
    case 'failed':
      io.printFault(`${head}: ${facts.reason}`);
      return false;
  }
}

function issuesText(issues: readonly BundleIssue[]): string {
  const shown = issues.slice(0, ISSUES_SHOWN).map(({ path, message }) => `   ${path}: ${message}`);
  const rest = issues.length - shown.length;
  return [...shown, ...(rest > 0 ? [`   and ${rest} more`] : [])].join('\n');
}
