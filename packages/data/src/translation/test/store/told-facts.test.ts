import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createFactsIn } from '../../../facts/index.ts';
import { replacePromptNames } from '../../../prompt-names/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { buildTestProject } from '../../../test-project/index.ts';
import { readToldFacts } from '../../store/told-facts.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

const importedName = {
  kind: 'term' as const,
  source: 'Gate',
  aliases: [],
  target: 'дверь',
  note: null,
  mentionNote: null,
};

/** A project of one scene with a name it was imported with, and no fact. */
async function projectWithName() {
  const { db, userId, workspaceId } = database;
  const project = await buildTestProject(db, { userId, workspaceId }, { scenes: [[{}]] });
  const { id: projectId, language, scenes } = project;
  const place = { workspaceId, projectId, language };
  await replacePromptNames(db, place, [importedName]);
  return { projectId, language, sceneId: scenes[0]?.id ?? '' };
}

test('a project that never had a fact tells the names it was imported with', async () => {
  const { projectId, sceneId, language } = await projectWithName();
  expect(await readToldFacts(database.db, projectId, sceneId, language)).toEqual({
    factsVersion: 0,
    names: [importedName],
    unspoken: {},
  });
});

test('a project with facts tells them with their version, and none of those names', async () => {
  const { projectId, sceneId, language } = await projectWithName();
  const { db } = database;
  const term = { id: randomUUIDv7(), source: 'Gate', target: 'ворота', note: null };
  const address = { id: randomUUIDv7(), voice: { lineKind: 'narration' as const }, form: 'вы' };
  const facts = {
    projectId,
    language,
    characters: [],
    terms: [{ ...term, termKind: null, forbidden: [], humanFields: [] }],
    addresses: [{ ...address, quote: null, humanFields: [] }],
  };
  const made = await db.transaction((transaction) => createFactsIn(transaction, facts));
  expect(made).toEqual({ kind: 'created', version: 1 });
  expect(await readToldFacts(db, projectId, sceneId, language)).toEqual({
    factsVersion: 1,
    names: [{ ...importedName, target: 'ворота' }],
    unspoken: { narration: 'вы' },
  });
});
