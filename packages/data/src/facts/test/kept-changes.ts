import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Database } from '../../database/index.ts';
import { factChangeLines, factChanges, projects } from '../../database/index.ts';

/** What a change did to one row of a fact, with the lines it touches by their languages. */
interface KeptRow {
  factId: string;
  /** What the original says of the fact when left out. */
  language?: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown>;
  lines?: Record<string, readonly string[]>;
}

/** Keeps a human's change that gave the project's facts the version: every row a test's own. */
export async function keepChange(
  { db, userId }: { db: Database; userId: string },
  projectId: string,
  version: number,
  rows: readonly KeptRow[],
): Promise<void> {
  await db.update(projects).set({ factsVersion: version }).where(eq(projects.id, projectId));
  for (const { factId, language = null, before = {}, after = {}, lines = {} } of rows) {
    const id = randomUUIDv7();
    const source = { changedBy: 'human', authorId: userId } as const;
    const kept = { id, projectId, version, factId, language, before, after };
    await db.insert(factChanges).values({ ...kept, reason: 'edit', ...source });
    const touched = Object.entries(lines).flatMap(([of, lineIds]) =>
      lineIds.map((lineId) => ({ projectId, changeId: id, lineId, language: of })),
    );
    if (touched.length > 0) {
      await db.insert(factChangeLines).values(touched);
    }
  }
}
