import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scenes } from '../../../../database/index.ts';
import { changeFact, createFactsIn } from '../../../../facts/index.ts';
import { replacePromptNames } from '../../../../prompt-names/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { answerTo, sceneWork } from '../../scene-work.ts';

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

describe('the job that translates a scene', () => {
  test('gives the model the languages and the names of a project with no facts', async () => {
    const work = await sceneWork(database, [{ source: 'Hello, Gate', speaker: 'npc_1' }]);
    const { projectId, language } = work;
    const { workspaceId } = database;
    const noNotes = { note: null, mentionNote: null, aliases: [] };
    await replacePromptNames(database.db, { workspaceId, projectId, language }, [
      { kind: 'character', source: 'npc_1', target: 'The Guard', ...noNotes },
      { kind: 'term', source: 'Gate', target: 'The Portal', ...noNotes },
    ]);
    expect(await work.pass()).toMatchObject({ kind: 'done' });
    const [request] = work.requests;
    expect(request?.system).toContain('from Japanese into Korean');
    expect(request?.user).toContain('1. [dialogue] (speaker: The Guard) Hello, Gate');
    expect(request?.user).toContain('- Gate → The Portal');
    expect(await work.factsVersions()).toEqual([[0], [0]]);
  });

  test('gives the model the facts of a project that has them, and none of its names', async () => {
    const work = await sceneWork(database, [
      { source: 'Hello, Gate', speaker: 'Guard' },
      { source: 'Oren waves.' },
    ]);
    const { projectId, language } = work;
    const { db, workspaceId } = database;
    const named = { source: 'Gate', target: 'The Portal', aliases: [], note: null };
    const names = [{ kind: 'term', ...named, mentionNote: null }];
    await replacePromptNames(db, { workspaceId, projectId, language }, names);
    const card = { id: randomUUIDv7(), aliases: [], description: null, humanFields: [] };
    const guard = { ...card, sourceName: 'Guard', gender: 'female', name: 'The Guard' } as const;
    const oren = { ...card, id: randomUUIDv7(), sourceName: 'Oren', gender: 'male' } as const;
    const gate = {
      id: randomUUIDv7(),
      source: 'Gate',
      termKind: 'place',
      target: 'The Arch',
    } as const;
    const form = { quote: null, humanFields: [] };
    const facts = {
      projectId,
      language,
      characters: [
        { ...guard, manner: 'short sentences', note: 'never laughs' },
        { ...oren, name: null, manner: 'slow', note: null },
      ],
      terms: [{ ...gate, forbidden: [], note: null, humanFields: [] }],
      addresses: [
        { ...form, id: randomUUIDv7(), voice: { speakerId: guard.id }, form: 'du' },
        { ...form, id: randomUUIDv7(), voice: { lineKind: 'narration' as const }, form: 'Sie' },
      ],
    };
    const made = await db.transaction((transaction) => createFactsIn(transaction, facts));
    expect(made).toEqual({ kind: 'created', version: 1 });
    expect(await work.pass()).toMatchObject({ kind: 'done' });
    expect(work.requests.map(({ user }) => user)).toEqual([
      `# Characters
- Guard → The Guard: female; short sentences; never laughs; says «du» to one person they speak to
- Oren: male
- [narration] lines: say «Sie» to the reader

# Glossary
- Gate → The Arch

# Chunk to translate
1. [dialogue] (speaker: The Guard) Hello, Gate
2. [narration] Oren waves.`,
    ]);
    expect(await work.factsVersions()).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });
});

test("a title has the form of the one who bears it in the job's scene", async () => {
  const work = await sceneWork(database, [{ source: 'Ask the Keeper.', speaker: 'Guard' }]);
  const { projectId, sceneId, language } = work;
  const { db, userId } = database;
  const nextSceneId = randomUUIDv7();
  await db
    .insert(scenes)
    .values({ id: nextSceneId, projectId, key: 'the next scene', position: 1 });
  const none = { aliases: [], description: null, name: null, manner: null, note: null };
  const [ann, tom] = (['female', 'male'] as const).map((gender) => {
    const id = randomUUIDv7();
    return { ...none, id, sourceName: `card ${id}`, gender, humanFields: [] };
  });
  if (ann === undefined || tom === undefined) {
    throw new Error('the test made no cards');
  }
  const title = { id: randomUUIDv7(), source: 'Keeper', target: 'Warden', termKind: null };
  const terms = [{ ...title, forbidden: [], note: null, humanFields: [] }];
  const facts = { projectId, language, characters: [ann, tom], terms, addresses: [] };
  await db.transaction((transaction) => createFactsIn(transaction, facts));
  const borneIn = (characterId: string, id: string) => {
    return { characterId, firstSceneId: id, lastSceneId: id };
  };
  const set = {
    termKind: 'person' as const,
    bearers: [borneIn(ann.id, sceneId), borneIn(tom.id, nextSceneId)],
    forms: { female: 'Wardeness', male: 'Wardener' },
  };
  const source = { changedBy: 'human', authorId: userId } as const;
  const write = { fact: 'term', id: title.id, set } as const;
  const changed = await changeFact(db, { projectId, language, reason: 'edit', source, write });
  expect(changed).toMatchObject({ kind: 'changed', version: 2 });

  expect(await work.pass()).toMatchObject({ kind: 'done' });

  expect(work.requests.map(({ user }) => user)).toEqual([
    `# Glossary
- Keeper → Wardeness

# Chunk to translate
1. [dialogue] (speaker: Guard) Ask the Keeper.`,
  ]);
  expect(await work.factsVersions()).toEqual([[2], [2]]);
});

describe('a fact changed while the model answers', () => {
  test('leaves the lines with the version their request told, and is in the next one', async () => {
    const work = await sceneWork(database, [{ source: 'Hello, Gate' }, {}]);
    const { projectId, language } = work;
    const { db, userId } = database;
    const id = randomUUIDv7();
    const gate = { id, source: 'Gate', termKind: null, target: 'The Arch' };
    const terms = [{ ...gate, forbidden: [], note: null, humanFields: [] }];
    const facts = { projectId, language, characters: [], terms, addresses: [] };
    await db.transaction((transaction) => createFactsIn(transaction, facts));
    const correction = {
      projectId,
      language,
      reason: 'edit',
      source: { changedBy: 'human', authorId: userId },
      write: { fact: 'term', id, set: { target: 'The Portal' } },
    } as const;
    let changed: Awaited<ReturnType<typeof changeFact>> | undefined;
    const outcome = await work.pass(async (rows) => {
      changed = await changeFact(db, correction);
      return answerTo(rows);
    });
    expect(changed).toMatchObject({ kind: 'changed', version: 2 });
    expect(outcome).toMatchObject({ kind: 'done' });
    expect(await work.factsVersions()).toEqual([
      [1, 1],
      [1, 1],
    ]);
    await work.askAgain();
    expect(await work.pass()).toMatchObject({ kind: 'done' });
    expect(await work.factsVersions()).toEqual([
      [2, 2],
      [2, 2],
    ]);
    const told = work.requests.map(({ user }) => /^- Gate → .*$/m.exec(user)?.[0]);
    expect(told).toEqual(['- Gate → The Arch', '- Gate → The Portal']);
  });
});
