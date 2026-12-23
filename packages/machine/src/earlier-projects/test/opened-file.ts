import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { removeTemporaryFolders, temporaryFolder } from '../../test-temporary-folder/index.ts';
import { openEarlier } from '../store/earlier-database.ts';
import { buildEarlierFile, changeFile } from './earlier-file.ts';

const databases: DatabaseSync[] = [];

/** The bytes of a file of the earlier generation, after a change of the test's own if any. */
export async function bytesOfFile(change?: string): Promise<Uint8Array<ArrayBuffer>> {
  const file = join(await temporaryFolder(), 'app.db');
  buildEarlierFile(file);
  if (change !== undefined) {
    changeFile(file, change);
  }
  return new Uint8Array(await readFile(file));
}

/** Such a file opened as the code opens it, closed by closeOpenedFiles. */
export async function openedFile(change?: string): Promise<DatabaseSync> {
  return openedBytes(await bytesOfFile(change));
}

/** The same for bytes the test has read itself. */
export function openedBytes(bytes: Uint8Array): DatabaseSync {
  const opened = openEarlier(bytes);
  if (opened.kind === 'refused') {
    throw new Error(`the file was not opened: ${opened.reason}: ${opened.detail}`);
  }
  databases.push(opened.database);
  return opened.database;
}

/** For afterEach: closes every database the test opened and removes its folders. */
export async function closeOpenedFiles(): Promise<void> {
  for (const database of databases.splice(0)) {
    database.close();
  }
  await removeTemporaryFolders();
}

/** What a call that must fail says; a call that does not fail fails the test. */
export function messageOf(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('the work did not fail');
}
