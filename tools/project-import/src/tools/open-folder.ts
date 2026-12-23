import type { LocalDatabase } from '@mythori/data/database/index.ts';
import { openExistingLocalDatabase, openLocalDatabase } from '@mythori/data/database/index.ts';
import { reasonOf } from '@mythori/data/errors/index.ts';
import { makeNewFolder } from '../system/new-folder.ts';
import type { TargetFolder } from '../types/import.ts';

type FolderOpen =
  | { kind: 'opened'; database: LocalDatabase }
  /** With a sentence that says what to do. */
  | { kind: 'refused'; reason: string };

// PostgreSQL's own words when another server holds the folder; Mythori's databases speak English.
const FOLDER_IS_HELD = 'lock file "postmaster.pid" already exists';

/** Opens the database the projects go into. One that is there is neither made anew nor changed. */
export async function openFolder({ kind, path }: TargetFolder): Promise<FolderOpen> {
  try {
    return kind === 'new' ? await openNew(path) : await openExisting(path);
  } catch (error) {
    const reason = reasonOf(error);
    if (reason.includes(FOLDER_IS_HELD)) {
      return refused(`Mythori is running on the data folder ${path}: close it and start again.`);
    }
    return refused(`The data folder ${path} could not be opened: ${reason}`);
  }
}

async function openNew(dataFolder: string): Promise<FolderOpen> {
  await makeNewFolder(dataFolder);
  return { kind: 'opened', database: await openLocalDatabase({ dataFolder, onLog }) };
}

async function openExisting(dataFolder: string): Promise<FolderOpen> {
  const open = await openExistingLocalDatabase({ dataFolder, onLog, bringForward: false });
  switch (open.kind) {
    case 'opened':
      return open;
    case 'no_database':
      return refused(`The folder ${dataFolder} holds no database of Mythori: check the path.`);
    case 'behind':
      return refused(
        `The database in ${dataFolder} is older than this tool: open Mythori once, close it and start again.`,
      );
  }
}

// What PostgreSQL prints of a failed statement can hold a text of a project, so it goes nowhere.
function onLog(): void {}

function refused(reason: string): FolderOpen {
  return { kind: 'refused', reason };
}
