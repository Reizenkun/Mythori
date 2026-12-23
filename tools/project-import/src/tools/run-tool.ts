import type { LocalDatabase } from '@mythori/data/database/index.ts';
import { reasonOf } from '@mythori/data/errors/index.ts';
import type { EarlierRead } from '@mythori/machine/src/earlier-projects/index.ts';
import {
  countRows,
  listProjects,
  openEarlier,
  readEarlierProject,
  readHeld,
} from '@mythori/machine/src/earlier-projects/index.ts';
import { writeProject } from '../store/write-project.ts';
import type { ProjectWritten, ToolEnd, ToolRequest, ToolSurroundings } from '../types/import.ts';
import { readArguments, USAGE } from './arguments.ts';
import { isDifferent } from './numbers.ts';
import { openFolder } from './open-folder.ts';
import { leftText, numbersText, projectsText } from './report.ts';

type ImportRequest = Extract<ToolRequest, { kind: 'import' }>;
type Read = Extract<EarlierRead, { kind: 'read' }>;

interface ProjectEnd {
  isImported: boolean;
  readerEnded: boolean;
}

const DONE: ToolEnd = { exitCode: 0, readerEnded: true };
const FAILED: ToolEnd = { exitCode: 1, readerEnded: true };

const ISSUES_SHOWN = 20;

const STOPPED = 'The import was stopped. A project whose table is not above was not kept.';

const HEADS = {
  imported: 'imported.',
  already_imported: 'already imported. Its names were taken from the file again.',
  already_differs:
    'not imported. It was imported before from other contents of the file, and nothing was changed.',
  not_kept: 'not imported. Its numbers differ from those of the file, and nothing of it was kept.',
} as const;

const WORKED_ON =
  'The file is the one it was imported from: where the numbers differ, the project was changed in Mythori since.';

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
    end = await importEach(database, request, io);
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
  { file, projectIds }: ImportRequest,
  io: ToolSurroundings,
): Promise<ToolEnd> {
  let isEveryImported = true;
  for (const projectId of projectIds) {
    // A stop that came before it is told by the reading, which then does not begin.
    const { isImported, readerEnded } = await importOne(database, { file, projectId }, io);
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
  { file, projectId }: { file: string; projectId: string },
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
    return { isImported: tellWritten({ projectId, read, written }, io), readerEnded };
  } catch (error) {
    io.printFault(`Project ${projectId}: not imported: ${reasonOf(error)}`);
    return { isImported: false, readerEnded };
  }
}

/** Says what became of a project read; whether it stands in the database with the file's numbers. */
function tellWritten(
  { projectId, read, written }: { projectId: string; read: Read; written: ProjectWritten },
  io: ToolSurroundings,
): boolean {
  if (written.kind === 'refused') {
    const issues = written.issues.slice(0, ISSUES_SHOWN);
    io.printFault(
      [
        `Project ${projectId}: not imported. What was read of it does not hold together, in ${written.issues.length} places:`,
        ...issues.map(({ path, message }) => `   ${path}: ${message}`),
      ].join('\n'),
    );
    return false;
  }
  const { kind, rows } = written;
  const isDifferentNow = rows.some(isDifferent);
  const isWorkedOn = kind === 'already_imported' && isDifferentNow;
  io.print(
    [
      `Project ${projectId}: ${HEADS[kind]}`,
      numbersText(rows),
      ...(isWorkedOn ? [WORKED_ON] : []),
      leftText(read),
    ].join('\n'),
  );
  return !isDifferentNow && (kind === 'imported' || kind === 'already_imported');
}
