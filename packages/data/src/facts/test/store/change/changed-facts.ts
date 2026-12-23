import { expect } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { changeFact } from '../../../store/change.ts';
import type { AppliedChange, FactChange } from '../../../types/facts.ts';
import { factRows } from '../../fact-rows.ts';

type Rows = Awaited<ReturnType<typeof factRows>>;

/**
 * Makes the change, and checks that it is told and kept as these changes of the fact's rows, of
 * one version, and that the rows of the project's facts are the ones named, with every other as it
 * was. `rowsAfter` gets the rows from before the change.
 */
export async function expectChanged(
  db: Database,
  change: FactChange,
  told: readonly Pick<AppliedChange, 'factId' | 'language' | 'before' | 'after'>[],
  rowsAfter: (before: Rows) => Partial<Rows>,
): Promise<void> {
  const { projectId, reason, source, write } = change;
  const before = await factRows(db, projectId);
  const version = (before.projects[0]?.version ?? 0) + 1;
  const outcome = await changeFact(db, change);
  const changes = told.map((row) => {
    const humanBefore = expect.any(Array);
    return { changeId: expect.any(String), fact: write.fact, humanBefore, ...row };
  });
  expect(outcome).toEqual({ kind: 'changed', version, changes, lines: 0 });
  const kept = told.map((row) => {
    const id = expect.any(String);
    return { id, projectId, version, ...row, reason, ...source, createdAt: expect.any(Date) };
  });
  expect(await factRows(db, projectId)).toEqual({
    ...before,
    ...rowsAfter(before),
    projects: [{ version }],
    changes: [...before.changes, ...kept],
  });
}

/** Tries the change, and checks what became of it and that no row of the project's facts changed. */
export async function expectNoChange(
  db: Database,
  change: FactChange,
  outcome: Awaited<ReturnType<typeof changeFact>>,
): Promise<void> {
  const before = await factRows(db, change.projectId);
  expect(await changeFact(db, change)).toEqual(outcome);
  expect(await factRows(db, change.projectId)).toEqual(before);
}
