import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { addressTranslations, terms, termTranslations } from '../../../database/index.ts';
import { readFacts } from '../../../facts/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { importFacts } from '../../store/import-facts.ts';
import { importLines } from '../../store/import-lines.ts';
import { bundleDigest } from '../../tools/bundle-digest.ts';
import { importedId } from '../../tools/imported-id.ts';
import type { FactsImport } from '../../types/import.ts';
import { factsPartOf, factsVersionOf, rowsOf } from '../fact-rows.ts';
import { LANGUAGE, smallBundle } from '../small-bundle.ts';
import { changed, FACTS_COUNTS, firstWith, smallFacts } from '../small-facts.ts';

const LINES_DIGEST = 'the digest of the lines beside the facts';

let database: TestDatabase | undefined;
let db: Database;
let userId: string;
let workspaceId: string;

beforeAll(async () => {
  database = await openTestDatabase();
  ({ db, userId, workspaceId } = database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

function imported(bundle: unknown): Promise<FactsImport> {
  return importFacts(db, { workspaceId, userId }, bundle, { linesDigest: LINES_DIGEST });
}

function idIn(mark: string, kind: string, oldKey: string): string {
  return importedId(workspaceId, mark, kind, oldKey);
}

async function withLines(mark: string): Promise<string> {
  const lines = await importLines(db, { workspaceId, userId }, smallBundle(mark));
  if (lines.kind !== 'imported') {
    throw new Error(`the lines were not imported: ${lines.kind}`);
  }
  return lines.projectId;
}

const byId = <Row extends { id: string }>(rows: Row[]): Row[] =>
  rows.toSorted((one, other) => (one.id < other.id ? -1 : 1));

describe('facts imported', () => {
  test('stand in the database field by field, and count as the bundle', async () => {
    const mark = 'whole facts';
    const projectId = await withLines(mark);
    const outcome = await imported(smallFacts(mark));
    expect(outcome).toEqual({ kind: 'imported', projectId, counts: FACTS_COUNTS });

    const rows = await rowsOf(db, projectId);
    const keeper = idIn(mark, 'character', '등대지기');
    const anya = idIn(mark, 'character', 'Аня');
    const captain = idIn(mark, 'character', '船長');
    expect(rows.characters).toEqual(
      byId([
        {
          id: keeper,
          projectId,
          kind: 'character',
          sourceName: '등대지기',
          aliases: ['아저씨', '김 씨'],
          gender: null,
          isRole: false,
          description: 'Vive no farol.',
          humanFields: ['gender'],
        },
        {
          id: anya,
          projectId,
          kind: 'character',
          sourceName: 'Аня',
          aliases: [],
          gender: 'female',
          isRole: false,
          description: null,
          humanFields: [],
        },
        {
          id: captain,
          projectId,
          kind: 'character',
          sourceName: '船長',
          aliases: [],
          gender: 'not_shown',
          isRole: false,
          description: 'Comanda o navio.',
          humanFields: ['gender', 'description'],
        },
      ]),
    );
    const [port, noPort, light] = ['1', '2', '3'].map((key) => idIn(mark, 'term', key));
    const term = { projectId, kind: 'term' };
    expect(rows.terms).toEqual(
      byId([
        { ...term, id: port as string, source: '港', termKind: 'place', humanFields: [] },
        { ...term, id: noPort as string, source: '港', termKind: null, humanFields: ['termKind'] },
        {
          ...term,
          id: light as string,
          source: 'lighthouse',
          termKind: 'other',
          humanFields: ['termKind'],
        },
      ]),
    );
    const ofKeeper = idIn(mark, 'address', '등대지기');
    const ofNarration = idIn(mark, 'address', 'kind:narration');
    const address = { projectId, kind: 'address' };
    expect(rows.addresses).toEqual(
      byId([
        { ...address, id: ofKeeper, speakerId: keeper, lineKind: null },
        { ...address, id: ofNarration, speakerId: null, lineKind: 'narration' },
      ]),
    );
    expect(rows.facts).toEqual(
      byId([
        ...[keeper, anya, captain].map((id) => ({ id, projectId, kind: 'character' })),
        ...rows.terms.map(({ id }) => ({ id, projectId, kind: 'term' })),
        ...rows.addresses.map(({ id }) => ({ id, projectId, kind: 'address' })),
      ]),
    );
    // A bundle says of no term whom it is said of, and of no scene who narrates it.
    expect([rows.termBearers, rows.sceneNarrators]).toEqual([[], []]);

    expect(await factsPartOf(db, projectId)).toEqual({
      projectId,
      part: 'facts',
      format: 1,
      digest: bundleDigest(smallFacts(mark)),
      baseDigest: LINES_DIGEST,
      counts: FACTS_COUNTS,
      importedAt: expect.any(Date),
    });
    expect(await factsVersionOf(db, projectId)).toBe(1);
  });

  test("keep a human's name, a model's manner and a gender he left empty apart on one card", async () => {
    const mark = 'whose card';
    const projectId = await withLines(mark);
    await imported(smallFacts(mark));
    const rows = await rowsOf(db, projectId);
    const id = idIn(mark, 'character', '등대지기');
    expect(rows.characters.find((row) => row.id === id)).toMatchObject({
      gender: null,
      description: 'Vive no farol.',
      humanFields: ['gender'],
    });
    expect(rows.characterTranslations.find((row) => row.characterId === id)).toEqual({
      projectId,
      characterId: id,
      language: LANGUAGE,
      name: 'Faroleiro',
      manner: 'Frases curtas.',
      note: null,
      humanFields: ['name'],
    });
    const { characters: shown } = await readFacts(db, projectId, LANGUAGE);
    const card = shown.find((character) => character.id === id);
    expect(card?.humanFields.toSorted()).toEqual(['gender', 'name']);
  });

  test('keep what a language says of the other characters: a value, or a field a human left empty', async () => {
    const mark = 'other cards';
    const projectId = await withLines(mark);
    await imported(smallFacts(mark));
    const { characterTranslations: rows } = await rowsOf(db, projectId);
    const of = (key: string) => {
      return rows.find((row) => row.characterId === idIn(mark, 'character', key));
    };
    const empty = { name: null, manner: null, note: null };
    expect(of('Аня')).toMatchObject({
      ...empty,
      name: 'Ânia',
      note: 'Filha do capitão.',
      humanFields: [],
    });
    expect(of('船長')).toMatchObject({ ...empty, humanFields: ['note'] });
  });

  test("keep a term with no translation and a human's note, and the others in every field", async () => {
    const mark = 'terms';
    const projectId = await withLines(mark);
    await imported(smallFacts(mark));
    const { termTranslations: rows } = await rowsOf(db, projectId);
    const of = (key: string) => rows.find((row) => row.termId === idIn(mark, 'term', key));
    const common = { projectId, language: LANGUAGE };
    expect(rows).toHaveLength(3);
    expect(of('1')).toEqual({
      ...common,
      termId: idIn(mark, 'term', '1'),
      target: 'porto',
      forms: {},
      forbidden: ['cais', 'doca'],
      note: 'onde ficam os navios',
      humanFields: [],
    });
    expect(of('2')).toEqual({
      ...common,
      termId: idIn(mark, 'term', '2'),
      target: null,
      forms: {},
      forbidden: [],
      note: 'nunca «cais»',
      humanFields: ['target', 'forbidden', 'note'],
    });
    expect(of('3')).toMatchObject({
      target: 'farol',
      note: null,
      humanFields: ['target', 'forbidden', 'note'],
    });
  });

  test("keep a human's mark on the kind of his term, an empty kind too", async () => {
    const mark = 'kinds';
    const projectId = await withLines(mark);
    await imported(smallFacts(mark));
    const { terms: shown } = await readFacts(db, projectId, LANGUAGE);
    const of = (key: string) => shown.find(({ id }) => id === idIn(mark, 'term', key));
    const whole = ['termKind', 'target', 'forbidden', 'note'];
    expect(of('1')).toMatchObject({ termKind: 'place', humanFields: [] });
    expect(of('2')).toMatchObject({ termKind: null, humanFields: whole });
    expect(of('3')).toMatchObject({ termKind: 'other', humanFields: whole });
  });

  test('count a term of which the language says nothing', async () => {
    const mark = 'a term with nothing said';
    const projectId = await withLines(mark);
    const bundle = changed(mark, ({ terms: list }) => {
      list[0] = firstWith(list, { target: null, forbidden: [], note: null });
    });
    expect(await imported(bundle)).toEqual({ kind: 'imported', projectId, counts: FACTS_COUNTS });
    const { termTranslations: rows } = await rowsOf(db, projectId);
    const said = ['2', '3'].map((key) => idIn(mark, 'term', key));
    expect(rows.map(({ termId }) => termId).toSorted()).toEqual(said.toSorted());
  });

  test("keep a human's form of address and a model's, each as its own", async () => {
    const mark = 'forms';
    const projectId = await withLines(mark);
    await imported(smallFacts(mark));
    const { addressTranslations: rows } = await rowsOf(db, projectId);
    const of = (key: string) => rows.find((row) => row.addressId === idIn(mark, 'address', key));
    const common = { projectId, language: LANGUAGE };
    expect(rows).toHaveLength(2);
    expect(of('등대지기')).toEqual({
      ...common,
      addressId: idIn(mark, 'address', '등대지기'),
      form: 'você',
      quote: '船が着いたよ！',
      humanFields: ['form'],
    });
    expect(of('kind:narration')).toEqual({
      ...common,
      addressId: idIn(mark, 'address', 'kind:narration'),
      form: 'tu',
      quote: null,
      humanFields: [],
    });
  });

  test('are the bundle as it was given, though the caller changes it meanwhile', async () => {
    const mark = 'facts changed meanwhile';
    const projectId = await withLines(mark);
    const bundle = smallFacts(mark);
    const target = { workspaceId, userId };
    const base = { linesDigest: LINES_DIGEST };
    const importing = importFacts(db, target, bundle, base);
    bundle.mark = 'another';
    bundle.characters.length = 0;
    bundle.terms.length = 0;
    bundle.addresses.length = 0;
    target.workspaceId = '';
    base.linesDigest = 'another';
    expect(await importing).toEqual({ kind: 'imported', projectId, counts: FACTS_COUNTS });
    expect(await factsPartOf(db, projectId)).toMatchObject({
      digest: bundleDigest(smallFacts(mark)),
      baseDigest: LINES_DIGEST,
    });
  });

  test('waited for a lock and worked for no longer than the limits', async () => {
    const mark = 'limits';
    await withLines(mark);
    const limits = await db.transaction(async (transaction) => {
      const target = { workspaceId, userId };
      const base = { linesDigest: LINES_DIGEST };
      const outcome = await importFacts(transaction, target, smallFacts(mark), base);
      expect(outcome.kind).toBe('imported');
      const { rows } = await transaction.execute<{ wait: string; statement: string }>(sql`
        select current_setting('lock_timeout') as wait,
          current_setting('statement_timeout') as statement`);
      return rows[0];
    });
    expect(limits).toEqual({ wait: '5s', statement: '2min' });
  });
});

describe('a project whose facts were imported', () => {
  test('keeps them: the same bundle again, and another one', async () => {
    const mark = 'facts twice';
    const projectId = await withLines(mark);
    const standing = { projectId, counts: FACTS_COUNTS };
    expect(await imported(smallFacts(mark))).toEqual({ kind: 'imported', ...standing });
    const before = { rows: await rowsOf(db, projectId), part: await factsPartOf(db, projectId) };

    expect(await imported(smallFacts(mark))).toEqual({ kind: 'already_imported', ...standing });
    const another = changed(mark, ({ terms: list }) => {
      list.pop();
    });
    expect(await imported(another)).toEqual({ kind: 'already_differs', ...standing });
    expect({ rows: await rowsOf(db, projectId), part: await factsPartOf(db, projectId) }).toEqual(
      before,
    );
    expect(await factsVersionOf(db, projectId)).toBe(1);
  });

  test('keeps what a human changed since, and counts it', async () => {
    const mark = 'changed since';
    const projectId = await withLines(mark);
    await imported(smallFacts(mark));
    await db
      .update(addressTranslations)
      .set({ form: 'o senhor', humanFields: ['form'] })
      .where(eq(addressTranslations.addressId, idIn(mark, 'address', 'kind:narration')));
    const before = await rowsOf(db, projectId);
    for (const bundle of [smallFacts(mark), changed(mark, (given) => given.addresses.pop())]) {
      expect(await imported(bundle)).toMatchObject({ counts: { addresses: 2, humanAddresses: 2 } });
    }
    expect(await rowsOf(db, projectId)).toEqual(before);
  });

  test("counts a term as a human's by his mark on its kind alone", async () => {
    const mark = 'a kind changed since';
    await withLines(mark);
    await imported(smallFacts(mark));
    const termId = idIn(mark, 'term', '1');
    await db
      .update(terms)
      .set({ humanFields: ['termKind'] })
      .where(eq(terms.id, termId));
    await db.delete(termTranslations).where(eq(termTranslations.termId, termId));
    const outcome = await imported(smallFacts(mark));
    expect(outcome).toMatchObject({
      kind: 'already_imported',
      counts: { terms: 3, humanTerms: 3 },
    });
  });
});
