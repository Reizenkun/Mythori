import { randomUUIDv7 } from 'node:crypto';
import { createFactsIn } from '@mythori/data/facts/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { buildTestProject } from '@mythori/data/test-project/index.ts';
import {
  changeAnswer,
  FACT_CHANGE_PATH,
  FACTS_PATH,
  factEditAnswer,
  factsAnswer,
  TERM_PATH,
} from '@mythori/shared/contract/facts-api.ts';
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

/** Asks one route of the program, which must answer with 200. */
async function ask(method: string, path: string, body?: unknown): Promise<unknown> {
  const { baseUrl, headers } = backend;
  const answer = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...headers, 'content-type': 'application/json' },
    body: body === undefined ? null : JSON.stringify(body),
    signal: AbortSignal.timeout(FRAME_WAIT_MS),
  });
  expect(answer.status).toBe(200);
  return await answer.json();
}

test(
  'the facts of a project are read, corrected and read again, over the routes of the program',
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
    const term = {
      id: randomUUIDv7(),
      source: '港',
      termKind: null,
      target: 'port',
      forbidden: [],
      note: null,
      humanFields: [],
    };
    const { id: projectId, language } = project;
    const facts = { projectId, language, characters: [card], terms: [term], addresses: [] };
    const made = await db.transaction((transaction) => createFactsIn(transaction, facts));
    expect(made).toEqual({ kind: 'created', version: 1 });

    const factsPath = FACTS_PATH.replace(':projectId', projectId);
    expect(factsAnswer.parse(await ask('GET', factsPath))).toMatchObject({
      project: { id: projectId },
      language,
      version: 1,
      characters: [{ ...card, isSpeaker: true }],
      terms: [{ id: term.id, target: 'port', humanFields: [] }],
      addresses: [],
    });
    const termPath = TERM_PATH.replace(':projectId', projectId).replace(':factId', term.id);
    const edit = { language, set: { target: 'harbour 𠮷' } };
    expect(factEditAnswer.parse(await ask('PUT', termPath, edit))).toEqual({ version: 2 });
    expect(factsAnswer.parse(await ask('GET', factsPath))).toMatchObject({
      version: 2,
      characters: [{ ...card, isSpeaker: true }],
      terms: [{ id: term.id, target: 'harbour 𠮷', humanFields: ['target'] }],
    });
    const changePath = FACT_CHANGE_PATH.replace(':projectId', projectId).replace(':version', '2');
    expect(changeAnswer.parse(await ask('GET', changePath)).change).toMatchObject({
      version: 2,
      changedBy: 'human',
      rows: [{ label: '港', before: { target: 'port' }, after: { target: 'harbour 𠮷' } }],
    });
    expect(backend.journal).toEqual([]);
  },
  SOCKET_TEST_TIMEOUT_MS,
);
