import { randomUUIDv7 } from 'node:crypto';
import { createFactsIn } from '@mythori/data/facts/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { buildTestProject } from '@mythori/data/test-project/index.ts';
import { FACTS_PATH, factsAnswer } from '@mythori/shared/contract/facts-api.ts';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { FRAME_WAIT_MS, liveBackend, SOCKET_TEST_TIMEOUT_MS } from '../live-backend.ts';

let database: TestDatabase;
let backend: Awaited<ReturnType<typeof liveBackend>>;

beforeAll(async () => {
  database = await openTestDatabase();
  backend = await liveBackend(database);
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await backend?.close();
  await database?.close();
}, 2 * TEST_DATABASE_TIMEOUT_MS);

test(
  'the facts of a project, over the route of the program',
  async () => {
    const { db } = backend.data;
    const project = await buildTestProject(db, database, { scenes: [[{ speaker: '灯台守' }]] });
    const card = {
      id: randomUUIDv7(),
      sourceName: '灯台守',
      aliases: [],
      gender: null,
      description: null,
      name: 'keeper 𠮷',
      manner: null,
      note: null,
      humanFields: ['gender' as const],
    };
    const { id: projectId, language } = project;
    const facts = { projectId, language, characters: [card], terms: [], addresses: [] };
    const made = await db.transaction((transaction) => createFactsIn(transaction, facts));
    expect(made).toEqual({ kind: 'created', version: 1 });

    const { baseUrl, headers } = backend;
    const signal = AbortSignal.timeout(FRAME_WAIT_MS);
    const path = FACTS_PATH.replace(':projectId', projectId);
    const answer = await fetch(`${baseUrl}${path}`, { headers, signal });

    expect(answer.status).toBe(200);
    expect(factsAnswer.parse(await answer.json())).toMatchObject({
      project: { id: projectId },
      language,
      version: 1,
      characters: [{ ...card, isSpeaker: true }],
      terms: [],
      addresses: [],
    });
    expect(backend.journal).toEqual([]);
  },
  SOCKET_TEST_TIMEOUT_MS,
);
