import { randomUUIDv7 } from 'node:crypto';
import { checkAnswer, FACTS_CHANGED } from '@mythori/shared/contract/decisions-api.ts';
import {
  changeAnswer,
  changeLinesAnswer,
  changesAnswer,
  FACT_CHANGE_NOT_FOUND,
  FACT_NOT_FOUND,
  FACTS_BUSY,
  FACTS_NONE,
  factEditAnswer,
  factsAnswer,
} from '@mythori/shared/contract/facts-api.ts';
import {
  LINES_WINDOW_MAX,
  PROJECT_NOT_FOUND,
  PROJECTS_PATH,
} from '@mythori/shared/contract/projects-api.ts';
import { eq } from 'drizzle-orm';
import { type AnyElysia, Elysia } from 'elysia';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { projects, speakers, workspaces } from '../../database/index.ts';
import { invalidRequestAnswer } from '../../invalid-request/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  untilWaiting,
} from '../../test-database/index.ts';
import { buildTestProject } from '../../test-project/index.ts';
import { factsRoutes } from '../routes.ts';
import { changeFactIn } from '../store/change.ts';
import { createFactsIn } from '../store/create.ts';
import type { NewFacts } from '../types/facts.ts';
import { factRows } from './fact-rows.ts';
import { projectWithFacts } from './human-changes.ts';
import { keepChange } from './kept-changes.ts';
import { fullFacts, LANGUAGE, newProject, OTHER_LANGUAGE } from './new-facts.ts';
import { askedProject, storedDecisions } from './projects/asked-project.ts';
import { projectWithLines } from './projects/project-with-lines.ts';

interface Answer {
  status: number;
  body: unknown;
}

let database: TestDatabase;
let app: AnyElysia;

beforeAll(async () => {
  database = await openTestDatabase();
  const { db, workspaceId, userId } = database;
  app = new Elysia()
    .use(invalidRequestAnswer())
    .use(factsRoutes(() => ({ db, workspaceId, userId })));
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

async function get(projectId: string, query = ''): Promise<Answer> {
  const url = `http://localhost${PROJECTS_PATH}/${projectId}/facts${query}`;
  const response = await app.handle(new Request(url));
  return { status: response.status, body: await response.json() };
}

/** Sends an edit of a fact, by the path after that of the project's facts. */
async function put(projectId: string, fact: string, edit: unknown): Promise<Answer> {
  const url = `http://localhost${PROJECTS_PATH}/${projectId}/facts/${fact}`;
  const headers = { 'content-type': 'application/json' };
  const response = await app.handle(
    new Request(url, { method: 'PUT', headers, body: JSON.stringify(edit) }),
  );
  return { status: response.status, body: await response.json() };
}

function refusedAt(on: 'query' | 'body', path: string): Answer {
  const issues = [{ path, message: expect.any(String) }];
  return { status: 422, body: { error: { code: 'request.invalid', on, issues } } };
}

/** A project of the test's own with a card, a term and a form of address of each voice. */
async function givenFacts(): Promise<NewFacts> {
  const { db } = database;
  const given = fullFacts(await newProject(database));
  const outcome = await db.transaction((transaction) => createFactsIn(transaction, given));
  expect(outcome).toMatchObject({ kind: 'created' });
  return given;
}

describe('GET the facts of a project', () => {
  test('answers with the project and every fact in the language asked for', async () => {
    const given = await givenFacts();
    const { projectId, characters, terms, addresses } = given;
    const designation = characters[0]?.sourceName ?? '';
    await database.db.insert(speakers).values({ id: randomUUIDv7(), projectId, designation });

    const answer = await get(projectId, `?language=${LANGUAGE}`);

    expect(answer).toMatchObject({
      status: 200,
      body: {
        // Added in one write, the languages stand in the order of their tags.
        project: { id: projectId, targetLanguages: [OTHER_LANGUAGE, LANGUAGE] },
        language: LANGUAGE,
        version: 1,
        characters: [{ id: characters[0]?.id, isSpeaker: true, name: '등대지기' }],
        terms: [{ id: terms[0]?.id, target: '항구' }],
        addresses: [
          {
            id: addresses[0]?.id,
            voice: { speakerId: characters[0]?.id, sourceName: designation },
            form: '자네',
            humanFields: ['form'],
          },
          { id: addresses[1]?.id, voice: { lineKind: 'narration' }, form: '당신' },
        ],
      },
    });
    // The page reads the answer by this schema: nothing it needs is missing, nothing is dropped.
    expect(factsAnswer.parse(answer.body)).toEqual(answer.body);
  });

  test("speaks the project's first language when none is asked for", async () => {
    const { projectId } = await givenFacts();

    expect(await get(projectId)).toMatchObject({
      status: 200,
      body: {
        language: OTHER_LANGUAGE,
        characters: [{ gender: 'male', name: null }],
        terms: [{ termKind: 'place', target: null }],
        addresses: [{ form: null }, { form: null }],
      },
    });
  });

  test('takes a language of the project in any spelling, and refuses another', async () => {
    const projectId = await newProject(database);

    expect(await get(projectId, `?language=${LANGUAGE.toUpperCase()}`)).toMatchObject({
      status: 200,
      body: { language: LANGUAGE },
    });
    expect(await get(projectId, '?language=ru')).toEqual(refusedAt('query', 'language'));
  });

  test('answers with none for a project that has never had a fact', async () => {
    const projectId = await newProject(database);

    expect(await get(projectId)).toMatchObject({
      status: 200,
      body: { version: 0, characters: [], terms: [], addresses: [] },
    });
  });

  test("finds neither another workspace's project nor one that is not there", async () => {
    const { db, userId } = database;
    const workspaceId = randomUUIDv7();
    await db.insert(workspaces).values({ id: workspaceId, name: '', ownerId: userId });
    const foreign = await newProject({ db, userId, workspaceId });

    for (const projectId of [foreign, randomUUIDv7()]) {
      expect(await get(projectId)).toEqual({
        status: 404,
        body: { error: { code: PROJECT_NOT_FOUND } },
      });
    }
  });
});

describe('PUT an edit of a fact', () => {
  /** A fact of each kind, with an edit of it, and how the answer of the facts then shows it. */
  const EDITS = [
    {
      name: 'a character',
      list: 'characters',
      id: 'cardId',
      set: { name: '관리인', gender: 'not_shown' },
      marks: ['gender', 'name'],
    },
    {
      name: 'a character that is no one person',
      list: 'characters',
      id: 'cardId',
      set: { isRole: true, gender: null },
      marks: ['isRole', 'gender'],
    },
    { name: 'a term', list: 'terms', id: 'termId', set: { target: '부두' }, marks: ['target'] },
    {
      name: 'a term that names a person, with its form for a woman',
      list: 'terms',
      id: 'termId',
      set: { termKind: 'person', forms: { female: '여선장' } },
      marks: ['termKind', 'forms.female'],
    },
    {
      name: 'a form of address',
      list: 'addresses',
      id: 'addressId',
      set: { form: null },
      marks: ['form'],
    },
  ] as const;

  test.each(EDITS)("changes $name as the user's, and answers with the version", async (row) => {
    const { list, set, marks } = row;
    const { db, userId } = database;
    const project = await projectWithFacts(database);
    const { projectId } = project;
    const id = project[row.id];

    const answer = await put(projectId, `${list}/${id}`, { language: LANGUAGE, set });

    expect(answer).toEqual({ status: 200, body: { version: 2, lines: 0 } });
    expect(factEditAnswer.parse(answer.body)).toEqual(answer.body);
    const { body } = await get(projectId, `?language=${LANGUAGE}`);
    const facts = factsAnswer.parse(body);
    const shown = facts[list].find((fact) => fact.id === id);
    expect(shown).toMatchObject({ ...set, humanFields: expect.arrayContaining([...marks]) });
    expect(facts.version).toBe(2);
    const { changes } = await factRows(db, projectId);
    expect(changes.length).toBeGreaterThan(0);
    for (const change of changes) {
      expect(change).toMatchObject({
        factId: id,
        reason: 'edit',
        changedBy: 'human',
        authorId: userId,
      });
    }
  });

  test('names whom a term is said of', async () => {
    const { projectId, cardId, termId } = await projectWithFacts(database);
    const edit = { language: LANGUAGE, set: { bearers: [{ characterId: cardId }] } };

    const answer = await put(projectId, `terms/${termId}`, edit);

    expect(answer).toEqual({ status: 200, body: { version: 2, lines: 0 } });
    const everywhere = { firstSceneId: null, lastSceneId: null };
    const bearers = [{ characterId: cardId, sourceName: '灯台守', ...everywhere }];
    expect((await get(projectId)).body).toMatchObject({ terms: [{ bearers }] });
  });

  test("that names a value already a human's changes nothing, and gives no version", async () => {
    const { projectId, cardId } = await projectWithFacts(database);
    const before = await factRows(database.db, projectId);

    const answer = await put(projectId, `characters/${cardId}`, {
      language: LANGUAGE,
      set: { name: '등대지기' },
    });

    expect(answer).toEqual({ status: 200, body: { version: null, lines: 0 } });
    expect(await factRows(database.db, projectId)).toEqual(before);
  });

  test("that names the value a model gave makes it the user's, and gives a version", async () => {
    const { projectId, termId } = await projectWithFacts(database);

    const answer = await put(projectId, `terms/${termId}`, {
      language: LANGUAGE,
      set: { target: '항구' },
    });

    expect(answer).toEqual({ status: 200, body: { version: 2, lines: 0 } });
    const { body } = await get(projectId, `?language=${LANGUAGE}`);
    const term = factsAnswer.parse(body).terms.find(({ id }) => id === termId);
    expect(term?.target).toBe('항구');
    expect(term?.humanFields.toSorted()).toEqual(['forbidden', 'target']);
  });

  test('finds no fact that is not there, is of another kind or of another project', async () => {
    const { projectId, cardId } = await projectWithFacts(database);
    const other = await projectWithFacts(database);
    const edit = { language: LANGUAGE, set: { target: '부두' } };

    for (const id of [randomUUIDv7(), cardId, other.termId]) {
      expect(await put(projectId, `terms/${id}`, edit)).toEqual({
        status: 404,
        body: { error: { code: FACT_NOT_FOUND } },
      });
    }
    expect(await put(randomUUIDv7(), `terms/${other.termId}`, edit)).toEqual({
      status: 404,
      body: { error: { code: PROJECT_NOT_FOUND } },
    });
  });

  test('refuses a value the program does not keep, at its field', async () => {
    const { projectId, cardId, termId, addressId } = await projectWithFacts(database);
    const before = await factRows(database.db, projectId);
    const refused: [string, object, string][] = [
      [`characters/${cardId}`, { name: '관리인', manner: ' ' }, 'set.manner'],
      [`characters/${cardId}`, { gender: 'unknown' }, 'set.gender'],
      // The card keeps its gender, which a role has not.
      [`characters/${cardId}`, { isRole: true }, 'set'],
      [`terms/${termId}`, { note: '\u0000' }, 'set.note'],
      [`terms/${termId}`, { forms: { female: ' ' } }, 'set.forms.female'],
      // A term is said of a card, and this is none.
      [`terms/${termId}`, { bearers: [{ characterId: termId }] }, 'set'],
      [`addresses/${addressId}`, { form: '' }, 'set.form'],
      [`terms/${termId}`, {}, 'set'],
    ];

    for (const [fact, set, path] of refused) {
      const answer = await put(projectId, fact, { language: LANGUAGE, set });
      expect(answer, path).toEqual(refusedAt('body', path));
    }
    const inOther = { language: 'ru', set: { target: '부두' } };
    expect(await put(projectId, `terms/${termId}`, inOther)).toEqual(refusedAt('body', 'language'));
    expect(await factRows(database.db, projectId)).toEqual(before);
  });

  // The hold outlasts the edit's own limit, which therefore ends the wait.
  test('is told that the facts are busy while another write holds them', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const { projectId, termId } = await projectWithFacts(database);
    const held = heldLock(database.db, async (transaction) => {
      const isTheProject = eq(projects.id, projectId);
      await transaction.select().from(projects).where(isTheProject).for('no key update');
    });
    try {
      await held.locked;
      const edit = { language: LANGUAGE, set: { target: '부두' } };
      expect(await put(projectId, `terms/${termId}`, edit)).toEqual({
        status: 409,
        body: { error: { code: FACTS_BUSY } },
      });
    } finally {
      held.release();
      await held.done;
    }
  });
});

describe('GET the changes of the facts', () => {
  /** A project whose term was changed, which its second line names and its first does not. */
  async function changedTerm() {
    const { db } = database;
    const made = await buildTestProject(db, database, {
      scenes: [[{}, { speaker: 'A', source: '港へ', versions: [{ text: '항구로' }] }]],
    });
    const { id: projectId, scenes } = made;
    const given = fullFacts(projectId);
    await db.transaction((transaction) => createFactsIn(transaction, given));
    const [termId = '', lineId = ''] = [given.terms[0]?.id, scenes[0]?.lineIds[1]];
    const values = { before: { target: '항구' }, after: { target: null } };
    const lines = { [LANGUAGE]: [lineId] };
    await keepChange(database, projectId, 2, [
      { factId: termId, language: LANGUAGE, ...values, lines },
    ]);
    return { projectId, termId, lineId, sceneId: scenes[0]?.id, values };
  }

  test('answers with each that touches a line, with one of them, and with its lines', async () => {
    const { projectId, termId, lineId, sceneId, values } = await changedTerm();
    const change = {
      version: 2,
      at: expect.any(Number),
      changedBy: 'human',
      rows: [
        {
          changeId: expect.any(String),
          factId: termId,
          fact: 'term',
          label: '港',
          language: LANGUAGE,
          ...values,
        },
      ],
      lines: 1,
      waiting: 1,
      waitingKept: 0,
    };
    const common = { project: { id: projectId }, language: LANGUAGE };

    const all = await get(projectId, `/changes?language=${LANGUAGE}`);
    expect(all).toMatchObject({ status: 200, body: { ...common, changes: [change] } });
    expect(changesAnswer.parse(all.body)).toEqual(all.body);

    // The project's first language, when none is asked for.
    const one = await get(projectId, '/changes/2');
    const alone = { ...change, severalBearers: 0 };
    expect(one).toMatchObject({ status: 200, body: { ...common, change: alone } });
    expect(changeAnswer.parse(one.body)).toEqual(one.body);

    const lines = await get(projectId, '/changes/2/lines?from=0&to=200');
    expect(lines).toEqual({
      status: 200,
      body: {
        language: LANGUAGE,
        lines: [
          {
            lineId,
            sceneId,
            sceneKey: 'scene 1',
            sceneTitle: null,
            position: 1,
            speaker: 'A',
            source: '港へ',
            text: '항구로',
            lastChangedBy: 'model',
            isWaiting: true,
          },
        ],
      },
    });
    expect(changeLinesAnswer.parse(lines.body)).toEqual(lines.body);
    expect(await get(projectId, '/changes/2/lines?from=1&to=2')).toMatchObject({
      status: 200,
      body: { lines: [] },
    });
  });

  test('tells one number of lines for one save, wherever it is told', async () => {
    const { projectId, ids } = await projectWithLines(database);
    // Two fields of one card, each of which touches the same lines.
    const edit = { language: LANGUAGE, set: { gender: 'other', name: '미나코' } };

    const saved = await put(projectId, `characters/${ids.card}`, edit);

    const { version, lines } = factEditAnswer.parse(saved.body);
    expect(version).toBe(2);
    expect(lines).toBeGreaterThan(0);
    const all = changesAnswer.parse((await get(projectId, '/changes')).body);
    expect(all.changes.map((change) => change.lines)).toEqual([lines]);
    const one = changeAnswer.parse((await get(projectId, '/changes/2')).body);
    expect(one.change.lines).toBe(lines);
    const listed: string[] = [];
    for (let from = 0; from <= lines; from += 2) {
      const path = `/changes/2/lines?from=${from}&to=${from + 2}`;
      const window = changeLinesAnswer.parse((await get(projectId, path)).body);
      listed.push(...window.lines.map(({ lineId }) => lineId));
    }
    expect(listed).toHaveLength(lines);
    expect(new Set(listed).size).toBe(lines);
  });

  test('answers with none for facts that were never changed', async () => {
    const { projectId } = await givenFacts();

    expect(await get(projectId, '/changes')).toMatchObject({ status: 200, body: { changes: [] } });
  });

  test('finds no version that no change made, and no project that is not there', async () => {
    const { projectId } = await changedTerm();

    for (const path of ['/changes/1', '/changes/3', '/changes/3/lines?from=0&to=1']) {
      expect(await get(projectId, path), path).toEqual({
        status: 404,
        body: { error: { code: FACT_CHANGE_NOT_FOUND } },
      });
    }
    for (const path of ['/changes', '/changes/2', '/changes/2/lines?from=0&to=1']) {
      expect(await get(randomUUIDv7(), path), path).toEqual({
        status: 404,
        body: { error: { code: PROJECT_NOT_FOUND } },
      });
    }
  });

  test('refuses a language the project has not, and a window that is too wide', async () => {
    const { projectId } = await changedTerm();

    for (const path of ['/changes?', '/changes/2?', '/changes/2/lines?from=0&to=1&']) {
      const answer = await get(projectId, `${path}language=ru`);
      expect(answer, path).toEqual(refusedAt('query', 'language'));
    }
    const wide = `/changes/2/lines?from=0&to=${LINES_WINDOW_MAX + 1}`;
    expect(await get(projectId, wide)).toEqual(refusedAt('query', 'to'));
  });
});

describe('POST a check of the facts', () => {
  async function check(projectId: string): Promise<Answer> {
    const url = `http://localhost${PROJECTS_PATH}/${projectId}/facts/check`;
    const response = await app.handle(new Request(url, { method: 'POST' }));
    return { status: response.status, body: await response.json() };
  }

  const refusedWith = (status: number, code: string) => ({ status, body: { error: { code } } });

  test('answers with how many decisions it opened and settled, and how many are open', async () => {
    const { projectId } = await askedProject(database);

    const answer = await check(projectId);

    expect(answer).toEqual({ status: 200, body: { opened: 5, settled: 0, open: 5 } });
    expect(checkAnswer.parse(answer.body)).toEqual(answer.body);
    expect(await storedDecisions(database.db, projectId)).toHaveLength(5);
  });

  test("finds neither another workspace's project nor one that is not there", async () => {
    const { db } = database;
    const { projectId } = await askedProject(database);
    const workspaceId = randomUUIDv7();
    await db.insert(workspaces).values({ id: workspaceId, name: '', ownerId: database.userId });
    await db.update(projects).set({ workspaceId }).where(eq(projects.id, projectId));

    for (const id of [projectId, randomUUIDv7()]) {
      expect(await check(id)).toEqual(refusedWith(404, PROJECT_NOT_FOUND));
    }
    expect(await storedDecisions(db, projectId)).toEqual([]);
  });

  test('is refused for a project that has never had a fact', async () => {
    expect(await check(await newProject(database))).toEqual(refusedWith(409, FACTS_NONE));
  });

  describe('beside another write of the facts', { timeout: HELD_TEST_TIMEOUT_MS }, () => {
    test('is told that they changed, when the write was made meanwhile', async () => {
      const { projectId, cardChange } = await askedProject(database);
      const change = cardChange({ gender: 'female' });
      const held = heldLock(database.db, (transaction) => changeFactIn(transaction, change));
      let checking: Promise<Answer> | undefined;
      try {
        await held.locked;
        checking = check(projectId);
        await untilWaiting(held, checking);
        held.release();
        await held.done;
        expect(await checking).toEqual(refusedWith(409, FACTS_CHANGED));
      } finally {
        held.release();
        await Promise.allSettled([held.done, checking]);
      }
    });

    // The hold outlasts the check's own limit, which therefore ends the wait.
    test('is told that they are busy, when the write holds them for too long', async () => {
      const { projectId, cardChange } = await askedProject(database);
      const change = cardChange({ gender: 'female' });
      const held = heldLock(database.db, (transaction) => changeFactIn(transaction, change));
      try {
        await held.locked;
        expect(await check(projectId)).toEqual(refusedWith(409, FACTS_BUSY));
      } finally {
        held.release();
        await held.done;
      }
    });
  });
});
