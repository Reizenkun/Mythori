import { randomUUIDv7 } from 'node:crypto';
import type { Database } from '../../database/index.ts';
import { projects } from '../../database/index.ts';
import type { TestDatabase } from '../types/test-database.ts';

/** The smallest project of the workspace, made by the user, for the rows that name one: its id. */
export async function insertTestProject(
  db: Database,
  { workspaceId, userId }: Pick<TestDatabase, 'workspaceId' | 'userId'>,
): Promise<string> {
  const id = randomUUIDv7();
  await db.insert(projects).values({
    id,
    workspaceId,
    name: '',
    kind: 'developer_files',
    sourceLanguage: 'ja',
    notesLanguage: 'en',
    createdBy: userId,
  });
  return id;
}
