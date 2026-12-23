import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { lineTranslations } from '../../database/index.ts';
import { writeTranslation } from '../../line-write/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../test-database/index.ts';
import { changeFact } from '../store/change.ts';
import { readFacts } from '../store/read.ts';
import type { FactChange } from '../types/facts.ts';
import { factRows } from './fact-rows.ts';
import { LANGUAGE, OTHER_LANGUAGE } from './new-facts.ts';
import { projectWithLines } from './projects/project-with-lines.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** Every translation of the project's lines, with the version of the facts it was made by. */
function translationsOf(projectId: string) {
  return database.db
    .select()
    .from(lineTranslations)
    .where(eq(lineTranslations.projectId, projectId))
    .orderBy(asc(lineTranslations.lineId), asc(lineTranslations.language));
}

async function make(change: FactChange, version: number): Promise<void> {
  const outcome = await changeFact(database.db, change);
  expect(outcome).toMatchObject({ kind: 'changed', version });
}

describe('a second language of a project of developer files', () => {
  test('changes no fact and no line when it is added', async () => {
    const { db, userId } = database;
    const { projectId, lineIds, addOtherLanguage } = await projectWithLines(database);
    const written = await writeTranslation(db, {
      projectId,
      lineId: lineIds.get('names her') ?? '',
      language: LANGUAGE,
      text: '미나가 왔다.',
      expected: { seq: null, sourceRevision: 1 },
      source: { changedBy: 'human', authorId: userId },
    });
    expect(written).toMatchObject({ kind: 'written' });
    const [facts, translations] = [await factRows(db, projectId), await translationsOf(projectId)];
    expect(translations.map(({ factsVersion }) => factsVersion)).toContain(1);
    await addOtherLanguage();
    expect(await factRows(db, projectId)).toEqual(facts);
    expect(await translationsOf(projectId)).toEqual(translations);
  });

  test('has facts of its own: what is written in it leaves those of the first as they were', async () => {
    const { db } = database;
    const { projectId, ids, changeOf, addOtherLanguage } = await projectWithLines(database);
    await addOtherLanguage();
    const { version: _, ...first } = await readFacts(db, projectId, LANGUAGE);
    const inOther = (write: FactChange['write']) => changeOf(write, OTHER_LANGUAGE);
    const set = { name: 'Mina', manner: 'lentement' };
    await make(inOther({ fact: 'character', id: ids.card, set }), 2);
    await make(inOther({ fact: 'term', id: ids.term, set: { target: 'le port' } }), 3);
    await make(inOther({ fact: 'address', id: ids.ofMina, set: { form: 'tu' } }), 4);
    expect(await readFacts(db, projectId, LANGUAGE)).toEqual({ version: 4, ...first });
    const other = await readFacts(db, projectId, OTHER_LANGUAGE);
    expect(other.characters).toContainEqual(expect.objectContaining({ id: ids.card, ...set }));
    expect(other.terms).toContainEqual(
      expect.objectContaining({ id: ids.term, target: 'le port' }),
    );
    expect(other.addresses).toContainEqual(
      expect.objectContaining({ id: ids.ofMina, form: 'tu', humanFields: ['form'] }),
    );
  });

  test('is touched by a change of what the original says, and by none of the first language', async () => {
    const { ids, changeOf, touchedBy, addOtherLanguage } = await projectWithLines(database);
    await addOtherLanguage();
    await make(changeOf({ fact: 'term', id: ids.term, set: { target: '포구' } }), 2);
    expect(Object.keys(await touchedBy(2))).toEqual(['ko in ko']);
    await make(changeOf({ fact: 'character', id: ids.card, set: { gender: 'other' } }), 3);
    expect(Object.keys(await touchedBy(3)).sort()).toEqual(['original in fr', 'original in ko']);
  });
});
