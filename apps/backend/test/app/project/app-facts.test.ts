import { randomUUIDv7 } from 'node:crypto';
import { createFactsIn } from '@mythori/data/facts/index.ts';
import type { TestDatabase } from '@mythori/data/test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '@mythori/data/test-database/index.ts';
import { buildTestProject } from '@mythori/data/test-project/index.ts';
import {
  checkAnswer,
  DECISION_ROWS_PATH,
  DECISIONS_PATH,
  decisionsAnswer,
  FACTS_CHECK_PATH,
  rowsAnswer,
} from '@mythori/shared/contract/decisions-api.ts';
import {
  CHARACTER_PATH,
  changeAnswer,
  changeLinesAnswer,
  changesAnswer,
  FACT_CHANGE_PATH,
  FACT_CHANGES_PATH,
  FACTS_PATH,
  factEditAnswer,
  factsAnswer,
  NARRATOR_PATH,
  narratorAnswer,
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
    const toThePort = { source: '港へ。', versions: [{ text: 'To the port 𠮷.' }] };
    const project = await buildTestProject(db, database, {
      scenes: [[{ speaker: '灯台守' }, toThePort]],
    });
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
    const saved = factEditAnswer.parse(await ask('PUT', termPath, edit));
    expect(saved).toEqual({ version: 2, lines: 1 });
    expect(factsAnswer.parse(await ask('GET', factsPath))).toMatchObject({
      version: 2,
      characters: [{ ...card, isSpeaker: true }],
      terms: [{ id: term.id, target: 'harbour 𠮷', humanFields: ['target'] }],
    });
    const changePath = FACT_CHANGE_PATH.replace(':projectId', projectId).replace(':version', '2');
    const { severalBearers, ...change } = changeAnswer.parse(await ask('GET', changePath)).change;
    expect(severalBearers).toBe(0);
    expect(change).toMatchObject({
      version: 2,
      changedBy: 'human',
      rows: [{ label: '港', before: { target: 'port' }, after: { target: 'harbour 𠮷' } }],
      lines: 1,
      waiting: 1,
      waitingKept: 0,
    });
    const changesPath = FACT_CHANGES_PATH.replace(':projectId', projectId);
    expect(changesAnswer.parse(await ask('GET', changesPath)).changes).toEqual([change]);
    const linesPath = `${changePath}/lines?from=0&to=200`;
    expect(changeLinesAnswer.parse(await ask('GET', linesPath)).lines).toMatchObject([
      { position: 1, source: '港へ。', text: 'To the port 𠮷.', isWaiting: true },
    ]);
    expect(backend.journal).toEqual([]);
  },
  SOCKET_TEST_TIMEOUT_MS,
);

test(
  'the facts of a project are checked, and an edit answers the decisions the check opened',
  async () => {
    const { db } = backend.data;
    const project = await buildTestProject(db, database, { scenes: [[{ speaker: '灯台守' }]] });
    const { id: projectId, language } = project;
    const id = randomUUIDv7();
    const unsaid = { gender: null, description: null, name: null, manner: null, note: null };
    const card = { id, sourceName: '灯台守', aliases: [], ...unsaid, humanFields: [] };
    const facts = { projectId, language, characters: [card], terms: [], addresses: [] };
    await db.transaction((transaction) => createFactsIn(transaction, facts));

    const checkPath = FACTS_CHECK_PATH.replace(':projectId', projectId);
    const first = checkAnswer.parse(await ask('POST', checkPath));
    expect(first).toEqual({ opened: 2, settled: 0, open: 2 });
    const decisionsPath = DECISIONS_PATH.replace(':projectId', projectId);
    expect(decisionsAnswer.parse(await ask('GET', decisionsPath))).toMatchObject({
      project: { id: projectId },
      factsVersion: 1,
      checkedVersion: 1,
      groups: [
        { question: 'character_gender', language: null, open: 1, lines: 1 },
        { question: 'character_name', language, open: 1, lines: 1 },
      ],
    });
    const rowsPath = DECISION_ROWS_PATH.replace(':projectId', projectId);
    const window = `question=character_name&language=${language}&from=0&to=200`;
    expect(rowsAnswer.parse(await ask('GET', `${rowsPath}?${window}`))).toMatchObject({
      rows: [{ language, lines: 1, character: { id, sourceName: '灯台守', name: null } }],
      total: 1,
    });
    const cardPath = CHARACTER_PATH.replace(':projectId', projectId).replace(':factId', id);
    const edit = { language, set: { gender: 'male', name: 'keeper 𠮷' } };
    expect(factEditAnswer.parse(await ask('PUT', cardPath, edit))).toEqual({
      version: 2,
      lines: 1,
    });
    const answered = decisionsAnswer.parse(await ask('GET', decisionsPath));
    expect(answered).toMatchObject({ factsVersion: 2, checkedVersion: 1, groups: [] });
    const second = checkAnswer.parse(await ask('POST', checkPath));
    expect(second).toEqual({ opened: 0, settled: 0, open: 0 });
    expect(backend.journal).toEqual([]);
  },
  SOCKET_TEST_TIMEOUT_MS,
);

test(
  'a title, its bearer, its form and the narrator of a scene are asked for and answered',
  async () => {
    const { db } = backend.data;
    const lines = [{ speaker: '灯台守', source: '船長はどこだ。' }, { source: '夜だった。' }];
    const project = await buildTestProject(db, database, { scenes: [lines] });
    const { id: projectId, language, scenes } = project;
    const unsaid = { description: null, manner: null, note: null, humanFields: [] };
    const card = {
      id: randomUUIDv7(),
      sourceName: '灯台守',
      aliases: [],
      gender: 'female' as const,
      name: 'keeper',
      ...unsaid,
    };
    const term = { id: randomUUIDv7(), source: '船長', termKind: null, target: 'captain' };
    const terms = [{ ...term, forbidden: [], note: null, humanFields: [] }];
    const facts = { projectId, language, characters: [card], terms, addresses: [] };
    await db.transaction((transaction) => createFactsIn(transaction, facts));
    const pathOf = (path: string) => path.replace(':projectId', projectId);
    const check = async () => checkAnswer.parse(await ask('POST', pathOf(FACTS_CHECK_PATH)));
    const rowsOf = async (question: string) => {
      const window = `question=${question}&language=${language}&from=0&to=200`;
      const answer = await ask('GET', `${pathOf(DECISION_ROWS_PATH)}?${window}`);
      return rowsAnswer.parse(answer).rows;
    };
    const editTerm = (set: object) =>
      ask('PUT', pathOf(TERM_PATH).replace(':factId', term.id), { language, set });

    await editTerm({ termKind: 'person' });
    expect(await check()).toEqual({ opened: 2, settled: 0, open: 2 });
    const ofTitle = { id: term.id, source: '船長', target: 'captain' };
    expect(await rowsOf('term_bearer')).toMatchObject([
      { lines: 1, term: { ...ofTitle, bearers: [], missingForms: [] } },
    ]);
    const [scene] = scenes;
    expect(await rowsOf('scene_narrator')).toMatchObject([
      { lines: 1, scene: { id: scene?.id, key: scene?.key } },
    ]);

    await editTerm({ bearers: [{ characterId: card.id }] });
    expect(await check()).toEqual({ opened: 1, settled: 0, open: 2 });
    const bearers = [{ characterId: card.id, sourceName: '灯台守', gender: 'female' }];
    expect(await rowsOf('term_form')).toMatchObject([
      { language, lines: 1, term: { ...ofTitle, bearers, missingForms: ['female'] } },
    ]);

    await editTerm({ forms: { female: 'captain 𠮷' } });
    const narratorPath = pathOf(NARRATOR_PATH).replace(':sceneId', scene?.id ?? '');
    const narrator = { set: { person: 'first', characterId: null } };
    const told = factEditAnswer.parse(await ask('PUT', narratorPath, narrator));
    expect(told).toEqual({ version: 5, lines: 0 });
    expect(narratorAnswer.parse(await ask('GET', narratorPath))).toEqual({
      narrator: { person: 'first', character: null, humanFields: ['person', 'characterId'] },
    });
    const answered = decisionsAnswer.parse(await ask('GET', pathOf(DECISIONS_PATH)));
    expect(answered).toMatchObject({ factsVersion: 5, groups: [] });
    expect(backend.journal).toEqual([]);
  },
  SOCKET_TEST_TIMEOUT_MS,
);
