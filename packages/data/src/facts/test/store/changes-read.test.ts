import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { projectLanguages, scenes } from '../../../database/index.ts';
import type { VersionSource } from '../../../line-write/index.ts';
import { writeTranslation } from '../../../line-write/index.ts';
import { createQueue } from '../../../queue/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import type { TestLine } from '../../../test-project/index.ts';
import { buildTestProject } from '../../../test-project/index.ts';
import { changeFact } from '../../store/change.ts';
import { listChanges, readChange, readChangeLines } from '../../store/changes-read.ts';
import { createFactsIn } from '../../store/create.ts';
import type { ChangeLineRow, ChangeView } from '../../types/changes.ts';
import type { FactWrite } from '../../types/facts.ts';
import { humanChange } from '../human-changes.ts';
import { keepChange } from '../kept-changes.ts';
import {
  fullFacts,
  LANGUAGE,
  newCharacter,
  newFacts,
  newTerm,
  OTHER_LANGUAGE,
} from '../new-facts.ts';

let database: TestDatabase;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/**
 * A project into the two languages with a card, a term and a form of address of each voice, and
 * the lines of its scenes. The facts are of version 1.
 */
async function projectOf(...shape: TestLine[][]) {
  const project = await buildTestProject(db, database, { scenes: shape });
  const { id: projectId } = project;
  await db
    .insert(projectLanguages)
    .values({ projectId, language: OTHER_LANGUAGE, addedBy: database.userId });
  const given = fullFacts(projectId);
  const [card, term, ofSpeaker, ofKind] = [
    given.characters[0]?.id ?? '',
    given.terms[0]?.id ?? '',
    given.addresses[0]?.id ?? '',
    given.addresses[1]?.id ?? '',
  ];
  await db.transaction((transaction) => createFactsIn(transaction, given));
  const lines = project.scenes.map(({ lineIds }) => lineIds);
  return { projectId, scenes: project.scenes, lines, card, term, ofSpeaker, ofKind };
}

/** Writes over the version `seq` of the line's translation; null: the line has none. */
async function write(
  projectId: string,
  lineId: string | undefined,
  seq: number | null,
  source: VersionSource,
): Promise<void> {
  const written = await writeTranslation(db, {
    projectId,
    lineId: lineId ?? '',
    language: LANGUAGE,
    text: 'written again',
    expected: { seq, sourceRevision: 1 },
    source,
  });
  expect(written).toMatchObject({ kind: 'written' });
}

/** A model's write by the facts of the version. */
async function modelsBy(projectId: string, factsVersion: number): Promise<VersionSource> {
  const { workspaceId } = database;
  const job = { workspaceId, projectId, kind: 'translate', scope: 'scene' };
  const jobId = await createQueue(db).enqueue(job);
  return { changedBy: 'model', modelId: null, jobId, factsVersion };
}

function numbersOf(change: ChangeView | null) {
  return change && [change.lines, change.waiting, change.waitingKept];
}

describe('the lines a change touches', () => {
  test('wait until a model or a human writes them by the changed facts', async () => {
    const { projectId, term, lines } = await projectOf([
      { versions: [{ text: 'by a model' }] },
      { versions: [{ text: 'by a model' }] },
      { versions: [{ text: 'by a human', changedBy: 'human' }] },
      { versions: [{ text: 'on his word', changedBy: 'on_human_word' }] },
      { versions: [{ text: null, changedBy: 'human' }] },
      {},
      { versions: [{ text: 'not touched' }] },
    ]);
    const [ofModel, , ofHuman, , , bare] = lines[0] ?? [];
    const touched = { [LANGUAGE]: lines[0]?.slice(0, -1) ?? [] };
    await keepChange(database, projectId, 2, [
      { factId: term, language: LANGUAGE, lines: touched },
    ]);
    const numbers = async () => {
      const [listed] = await listChanges(db, projectId, LANGUAGE);
      const read = await readChange(db, projectId, LANGUAGE, 2);
      expect(read).toEqual({ ...listed, severalBearers: 0 });
      return numbersOf(read);
    };

    expect(await numbers()).toEqual([6, 4, 2]);
    // The model was asked before the change and answered after it.
    await write(projectId, ofModel, 1, await modelsBy(projectId, 1));
    expect(await numbers()).toEqual([6, 4, 2]);
    await write(projectId, ofModel, 2, await modelsBy(projectId, 2));
    expect(await numbers()).toEqual([6, 3, 2]);
    await write(projectId, ofHuman, 1, { changedBy: 'human', authorId: database.userId });
    expect(await numbers()).toEqual([6, 2, 1]);
    await write(projectId, bare, null, await modelsBy(projectId, 2));
    expect(await numbers()).toEqual([6, 2, 1]);
  });

  test('are counted once when two rows of the change touch them, each language by itself', async () => {
    const { projectId, card, lines } = await projectOf([{}, {}, {}]);
    const [first = '', second = '', third = ''] = lines[0] ?? [];
    await keepChange(database, projectId, 2, [
      {
        factId: card,
        before: { gender: 'male' },
        after: { gender: 'other' },
        lines: { [LANGUAGE]: [first, second], [OTHER_LANGUAGE]: [first, second] },
      },
      {
        factId: card,
        language: LANGUAGE,
        before: null,
        after: { name: '관리인' },
        lines: { [LANGUAGE]: [second, third] },
      },
    ]);
    const ofCard = { factId: card, fact: 'character', label: '灯台守', sceneId: null };
    const fact = { changeId: expect.any(String), ...ofCard };
    const original = { before: { gender: 'male' }, after: { gender: 'other' }, language: null };
    const ofLanguage = { before: null, after: { name: '관리인' }, language: LANGUAGE };
    const made = { version: 2, at: expect.any(Date), changedBy: 'human' };

    expect(await listChanges(db, projectId, LANGUAGE)).toEqual([
      {
        ...made,
        rows: [
          { ...fact, ...original },
          { ...fact, ...ofLanguage },
        ],
        lines: 3,
        waiting: 0,
        waitingKept: 0,
      },
    ]);
    expect(await listChanges(db, projectId, OTHER_LANGUAGE)).toEqual([
      { ...made, rows: [{ ...fact, ...original }], lines: 2, waiting: 0, waitingKept: 0 },
    ]);
  });
});

test('a change tells how many of its lines hold its title where several bear it', async () => {
  const {
    projectId,
    card,
    term,
    scenes: made,
  } = await projectOf(
    [{ source: '館長が来た。' }, { source: 'やあ。' }],
    [
      { source: '館長が港へ行く。' },
      { speaker: 'A', speakerDisplay: '館長', source: 'やあ。' },
      { source: '港は静かだ。' },
      { speaker: 'アキ', source: 'うん。' },
      { speaker: 'アキ', source: '館長室だ。' },
    ],
  );
  const other = newCharacter({ sourceName: 'アキ' });
  const title = newTerm({ source: '館長' });
  const terms = [title, newTerm({ source: '館長室' })];
  const facts = newFacts(projectId, { characters: [other], terms });
  await db.transaction((transaction) => createFactsIn(transaction, facts));
  const source = { changedBy: 'human', authorId: database.userId } as const;
  /** The lines of the human's change, and those of them where several bear the title. */
  const numbersAfter = async (write: FactWrite) => {
    const outcome = await changeFact(db, humanChange(write, { projectId, source }));
    const version = outcome.kind === 'changed' ? outcome.version : 0;
    const change = await readChange(db, projectId, LANGUAGE, version);
    return change && [change.lines, change.severalBearers];
  };
  const sceneId = made[1]?.id ?? '';
  // The other bears it in the second scene alone.
  const bearers = [
    { characterId: card },
    { characterId: other.id, firstSceneId: sceneId, lastSceneId: sceneId },
  ];
  const ofTitle = { fact: 'term', id: title.id } as const;

  const named = await numbersAfter({ ...ofTitle, set: { termKind: 'person', bearers } });
  expect(named).toEqual([3, 2]);
  const ofBearer = { fact: 'character', id: other.id, set: { gender: 'female' } } as const;
  // What she says herself, with no title in it or only inside a longer term, is among her lines
  // and is not counted.
  expect(await numbersAfter(ofBearer)).toEqual([5, 2]);
  // Another term, though one of its lines holds the title too.
  const ofTerm = { fact: 'term', id: term, set: { target: '부두' } } as const;
  expect(await numbersAfter(ofTerm)).toEqual([2, 0]);
  expect(await numbersAfter({ ...ofTitle, set: { termKind: 'place' } })).toEqual([3, 0]);
});

describe('the changes', () => {
  test('stand the newest first, without one that touches no line in the language', async () => {
    const { projectId, term, lines } = await projectOf([{}]);
    const touched = lines[0] ?? [];
    await keepChange(database, projectId, 2, [
      { factId: term, language: LANGUAGE, lines: { [LANGUAGE]: touched } },
    ]);
    await keepChange(database, projectId, 3, [{ factId: term, language: LANGUAGE }]);
    await keepChange(database, projectId, 4, [
      { factId: term, language: OTHER_LANGUAGE, lines: { [OTHER_LANGUAGE]: touched } },
    ]);
    await keepChange(database, projectId, 10, [
      { factId: term, language: LANGUAGE, lines: { [LANGUAGE]: touched } },
    ]);

    const listed = await listChanges(db, projectId, LANGUAGE);

    expect(listed.map(({ version }) => version)).toEqual([10, 2]);
    expect(numbersOf(await readChange(db, projectId, LANGUAGE, 3))).toEqual([0, 0, 0]);
    expect(await readChange(db, projectId, LANGUAGE, 4)).toBeNull();
    // The version the facts were made with, and one that is still to come.
    expect(await readChange(db, projectId, LANGUAGE, 1)).toBeNull();
    expect(await readChange(db, projectId, LANGUAGE, 11)).toBeNull();
  });

  test('of a project are its own', async () => {
    const [ours, theirs] = [await projectOf([{}]), await projectOf([{}])];
    for (const { projectId, term, lines } of [ours, theirs]) {
      const touched = { [LANGUAGE]: lines[0] ?? [] };
      await keepChange(database, projectId, 2, [
        { factId: term, language: LANGUAGE, lines: touched },
      ]);
    }

    const [listed, ...others] = await listChanges(db, ours.projectId, LANGUAGE);
    expect(others).toEqual([]);
    expect([listed?.lines, listed?.rows.map(({ factId }) => factId)]).toEqual([1, [ours.term]]);
    const read = await readChangeLines(db, windowOf(ours.projectId, 0, 10));
    expect(read.map(({ lineId }) => lineId)).toEqual(ours.lines[0]);
  });

  test.each([
    { of: 'a card', id: 'card', fact: 'character', label: '灯台守' },
    { of: 'a term', id: 'term', fact: 'term', label: '港' },
    { of: "a speaker's form of address", id: 'ofSpeaker', fact: 'address', label: '灯台守' },
    {
      of: 'a form of address nobody speaks',
      id: 'ofKind',
      fact: 'address',
      label: { lineKind: 'narration' },
    },
  ] as const)('of $of name it as the original does', async ({ id, fact, label }) => {
    const project = await projectOf([{}]);
    const { projectId } = project;
    await keepChange(database, projectId, 2, [{ factId: project[id], language: LANGUAGE }]);

    const change = await readChange(db, projectId, LANGUAGE, 2);

    expect(change?.rows).toMatchObject([{ factId: project[id], fact, label }]);
  });

  test("of a scene's narrator name the scene, though it touches no line", async () => {
    const { projectId, scenes: made } = await projectOf([{ speaker: 'A' }], [{}]);
    const sceneId = made[0]?.id ?? '';
    const source = { changedBy: 'human', authorId: database.userId } as const;
    const write = { fact: 'narrator', sceneId, set: { person: 'third' } } as const;
    await changeFact(db, humanChange(write, { projectId, source }));
    const change = await readChange(db, projectId, LANGUAGE, 2);
    expect(change).toMatchObject({ lines: 0, rows: [{ fact: 'narrator', sceneId }] });
  });

  test("of a scene's narrator name the scene by its title, else by its key", async () => {
    const { projectId, scenes: made } = await projectOf([{}]);
    const sceneId = made[0]?.id ?? '';
    const source = { changedBy: 'human', authorId: database.userId } as const;
    const write = { fact: 'narrator', sceneId, set: { person: 'third' } } as const;
    const outcome = await changeFact(db, humanChange(write, { projectId, source }));
    expect(outcome).toMatchObject({ kind: 'changed', version: 2 });
    const named = async () => (await readChange(db, projectId, LANGUAGE, 2))?.rows;

    expect(await named()).toMatchObject([{ fact: 'narrator', label: 'scene 1' }]);
    await db.update(scenes).set({ title: '朝の港' }).where(eq(scenes.id, sceneId));
    expect(await named()).toMatchObject([{ fact: 'narrator', label: '朝の港' }]);
    // The narration is among its lines: it stands in the list of all the corrections too.
    const listed = await listChanges(db, projectId, LANGUAGE);
    expect(listed).toMatchObject([{ version: 2, rows: [{ label: '朝の港' }], lines: 1 }]);
  });
});

function windowOf(projectId: string, from: number, to: number) {
  return { projectId, language: LANGUAGE, version: 2, from, to };
}

describe('a window of the lines', () => {
  test('goes by the scenes and the lines in them, and has each line once', async () => {
    const { projectId, card, scenes: made, lines } = await projectOf([{}, {}, {}], [{}, {}]);
    // The scene that was made first is read last.
    for (const [index, scene] of made.entries()) {
      await db
        .update(scenes)
        .set({ position: 10 - index })
        .where(eq(scenes.id, scene.id));
    }
    const [later = [], earlier = []] = lines;
    const touched = [...later.toReversed(), ...earlier.toReversed()];
    await keepChange(database, projectId, 2, [
      { factId: card, lines: { [LANGUAGE]: touched, [OTHER_LANGUAGE]: touched } },
      { factId: card, language: LANGUAGE, lines: { [LANGUAGE]: touched } },
    ]);

    const read: ChangeLineRow[] = [];
    for (const from of [0, 2, 4, 6]) {
      read.push(...(await readChangeLines(db, windowOf(projectId, from, from + 2))));
    }

    expect(read.map(({ lineId }) => lineId)).toEqual([...earlier, ...later]);
    expect(read.map(({ sceneKey, position }) => [sceneKey, position])).toEqual([
      ['scene 2', 0],
      ['scene 2', 1],
      ['scene 1', 0],
      ['scene 1', 1],
      ['scene 1', 2],
    ]);
  });

  test('gives a line with its scene, its speaker, its translation and whether it waits', async () => {
    const {
      projectId,
      term,
      scenes: made,
      lines,
    } = await projectOf([
      { speaker: 'A', source: 'said', versions: [{ text: 'by a model' }] },
      { speaker: 'A', speakerDisplay: 'shown name' },
      { versions: [{ text: null, changedBy: 'human' }] },
      { versions: [{ text: 'by a model' }] },
    ]);
    const [scene] = made;
    await db
      .update(scenes)
      .set({ title: "the game's name", givenTitle: 'given name' })
      .where(eq(scenes.id, scene?.id ?? ''));
    const touched = { [LANGUAGE]: lines[0] ?? [] };
    await keepChange(database, projectId, 2, [
      { factId: term, language: LANGUAGE, lines: touched },
    ]);
    await write(projectId, lines[0]?.[3], 1, { changedBy: 'human', authorId: database.userId });

    const common = { sceneId: scene?.id, sceneKey: 'scene 1', sceneTitle: 'given name' };
    const bare = { text: null, lastChangedBy: null, isWaiting: false };
    expect(await readChangeLines(db, windowOf(projectId, 0, 10))).toEqual(
      [
        {
          speaker: 'A',
          source: 'said',
          text: 'by a model',
          lastChangedBy: 'model',
          isWaiting: true,
        },
        { ...bare, speaker: 'shown name', source: 'line 2' },
        { ...bare, speaker: null, source: 'line 3', lastChangedBy: 'human' },
        {
          speaker: null,
          source: 'line 4',
          text: 'written again',
          lastChangedBy: 'human',
          isWaiting: false,
        },
      ].map((line, position) => ({
        ...common,
        ...line,
        lineId: lines[0]?.[position],
        position,
      })),
    );
  });
});
