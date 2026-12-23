import { randomUUIDv7 } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { sceneNarrators, scenes } from '../../../../database/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { changeFact, changeFactIn } from '../../../store/change.ts';
import { readNarrator } from '../../../store/read.ts';
import type { FactChange, FactWrite } from '../../../types/facts.ts';
import { expectChanged, expectNoChange } from '../../changed-facts.ts';
import { factRows } from '../../fact-rows.ts';
import { humanChange } from '../../human-changes.ts';
import { newProject, OTHER_LANGUAGE } from '../../new-facts.ts';
import { OTHER_CARD_NAME, titledProject } from '../../projects/titled-project.ts';

type NarratorSet = Extract<FactWrite, { fact: 'narrator' }>['set'];
type Titled = Awaited<ReturnType<typeof titledProject>>;

const REFUSED = { kind: 'refused', reason: 'value_refused' } as const;

let database: TestDatabase;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** The user's word about who narrates a scene of the project: its first when none is given. */
function narratorChange(project: Titled, set: NarratorSet, sceneId = project.first): FactChange {
  return project.changeOf({ fact: 'narrator', sceneId, set });
}

/** A project whose first scene is narrated by its card, in the first person: the narrator's id. */
async function narratedProject() {
  const project = await titledProject(database);
  const set = { person: 'first', characterId: project.cardId } as const;
  const outcome = await changeFact(db, narratorChange(project, set));
  expect(outcome).toMatchObject({ kind: 'changed' });
  const { narrators } = await factRows(db, project.projectId);
  return { project, factId: narrators[0]?.id ?? '' };
}

describe('the first word about who narrates a scene', () => {
  test.each<{ name: string; sent: (project: Titled) => NarratorSet }>([
    {
      name: 'a character, who says «I»',
      sent: ({ cardId }) => ({ person: 'first', characterId: cardId }),
    },
    {
      name: 'the first person, none of the characters',
      sent: () => ({ person: 'first', characterId: null }),
    },
    { name: 'the third person', sent: () => ({ person: 'third' }) },
    { name: 'the second person', sent: () => ({ person: 'second' }) },
    // The mark is what is kept: a human looked at the scene and left the person open.
    { name: 'no person, by the word of a human', sent: () => ({ person: null }) },
  ])('$name: makes the fact and its row, with nothing held before', async ({ sent }) => {
    const project = await titledProject(database);
    const { projectId, first: sceneId } = project;
    const change = narratorChange(project, sent(project));
    const { reason, source } = change;
    const after = sent(project);
    const before = await factRows(db, projectId);

    const outcome = await changeFact(db, change);

    const rows = await factRows(db, projectId);
    const id = rows.narrators[0]?.id ?? '';
    const told = { factId: id, language: null, before: null, after };
    expect(outcome).toEqual({
      kind: 'changed',
      version: 3,
      changes: [{ changeId: expect.any(String), fact: 'narrator', humanBefore: [], ...told }],
      lines: 0,
      settled: 0,
    });
    const head = { id, projectId, kind: 'narrator' };
    expect(rows).toEqual({
      ...before,
      projects: [{ version: 3 }],
      heads: expect.arrayContaining([...before.heads, head]),
      narrators: [
        {
          ...head,
          sceneId,
          person: null,
          characterId: null,
          ...after,
          humanFields: Object.keys(after),
        },
      ],
      changes: [
        ...before.changes,
        {
          id: expect.any(String),
          projectId,
          version: 3,
          ...told,
          reason,
          ...source,
          createdAt: expect.any(Date),
        },
      ],
    });
    expect(rows.heads).toHaveLength(before.heads.length + 1);
    await expectNoChange(db, change, { kind: 'unchanged' });
  });

  test('is of its scene alone: another scene gets a fact of its own', async () => {
    const { project, factId } = await narratedProject();
    const { projectId, first, last } = project;
    await changeFact(db, narratorChange(project, { person: 'third' }, last));
    const { narrators } = await factRows(db, projectId);
    const [ofFirst, ofLast] = [first, last].map((sceneId) =>
      narrators.find((narrator) => narrator.sceneId === sceneId),
    );
    expect(ofFirst).toMatchObject({ id: factId, person: 'first', characterId: project.cardId });
    expect(ofLast).toMatchObject({ person: 'third', characterId: null });
    expect(narrators).toHaveLength(2);
  });

  test('is none when no field is sent: no fact is made', async () => {
    const project = await titledProject(database);
    await expectNoChange(db, narratorChange(project, {}), { kind: 'unchanged' });
  });
});

describe('a change of who narrates a scene', () => {
  test.each<{
    name: string;
    sent: (project: Titled) => NarratorSet;
    before: (project: Titled) => NarratorSet;
  }>([
    {
      name: 'to another person, who is none of the characters',
      sent: () => ({ person: 'third', characterId: null }),
      before: ({ cardId }) => ({ person: 'first', characterId: cardId }),
    },
    {
      name: 'to another character',
      sent: ({ otherCardId }) => ({ characterId: otherCardId }),
      before: ({ cardId }) => ({ characterId: cardId }),
    },
    {
      name: 'to none of the characters',
      sent: () => ({ characterId: null }),
      before: ({ cardId }) => ({ characterId: cardId }),
    },
    {
      name: 'to nobody known: the row stays, empty, with the marks',
      sent: () => ({ person: null, characterId: null }),
      before: ({ cardId }) => ({ person: 'first', characterId: cardId }),
    },
  ])('$name', async ({ sent, before }) => {
    const { project, factId } = await narratedProject();
    const after = sent(project);
    const told = {
      factId,
      language: null,
      before: { ...before(project) },
      after: { ...after },
    };
    await expectChanged(db, narratorChange(project, after), [told], ({ narrators: [row] }) => {
      return row === undefined ? {} : { narrators: [{ ...row, ...after }] };
    });
  });

  test('tells only the field that is another since', async () => {
    const { project, factId } = await narratedProject();
    const { cardId, otherCardId } = project;
    const set = { person: 'first', characterId: otherCardId } as const;
    expect(await changeFact(db, narratorChange(project, set))).toMatchObject({
      changes: [{ factId, before: { characterId: cardId }, after: { characterId: otherCardId } }],
    });
  });

  test("to what is there makes it the human's; made again, it is none", async () => {
    const { project, factId } = await narratedProject();
    await db.update(sceneNarrators).set({ humanFields: [] }).where(eq(sceneNarrators.id, factId));
    const change = narratorChange(project, { person: 'first' });
    const held = { person: 'first' };
    const told = { factId, language: null, before: held, after: held };
    await expectChanged(db, change, [told], ({ narrators: [row] }) => {
      return row === undefined ? {} : { narrators: [{ ...row, humanFields: ['person'] }] };
    });
    await expectNoChange(db, change, { kind: 'unchanged' });
  });

  test('is what was given, though the caller changes it meanwhile', async () => {
    const { project } = await narratedProject();
    const change = narratorChange(project, { characterId: project.otherCardId });
    const changing = changeFact(db, change);
    Object.assign(change.write, { sceneId: project.last });
    if (change.write.fact === 'narrator') {
      Object.assign(change.write.set, { person: 'third', characterId: null });
    }
    expect(await changing).toMatchObject({ kind: 'changed' });
    const { narrators } = await factRows(db, project.projectId);
    expect(narrators).toMatchObject([
      { sceneId: project.first, person: 'first', characterId: project.otherCardId },
    ]);
  });

  test('limits the wait for a lock for the rest of the transaction', async () => {
    const { project } = await narratedProject();
    const shown = await db.transaction(async (transaction) => {
      await changeFactIn(transaction, narratorChange(project, { characterId: null }));
      const result = await transaction.execute<{ value: string }>(
        sql`select current_setting('lock_timeout') as value`,
      );
      return result.rows[0]?.value;
    });
    expect(shown).toBe('5s');
  });
});

describe('a refused word about who narrates leaves every row as it was', () => {
  test.each<{
    name: string;
    sent: (project: Titled, foreign: Titled) => NarratorSet;
  }>([
    {
      name: 'a character with the third person',
      sent: ({ cardId }) => ({ person: 'third', characterId: cardId }),
    },
    {
      name: 'a character with no person',
      sent: ({ cardId }) => ({ person: null, characterId: cardId }),
    },
    {
      name: 'another person over the character who is there',
      sent: () => ({ person: 'second' }),
    },
    {
      name: 'a card of another project',
      sent: (_, { cardId }) => ({ person: 'first', characterId: cardId }),
    },
    {
      name: 'a card that is not there',
      sent: () => ({ person: 'first', characterId: randomUUIDv7() }),
    },
    {
      name: 'a term in the place of a card',
      sent: ({ termId }) => ({ person: 'first', characterId: termId }),
    },
  ])('$name', async ({ sent }) => {
    const { project } = await narratedProject();
    const foreign = await titledProject(database);
    await expectNoChange(db, narratorChange(project, sent(project, foreign)), REFUSED);
  });

  test('a character alone, of a scene whose person nobody has said', async () => {
    const project = await titledProject(database);
    await expectNoChange(db, narratorChange(project, { characterId: project.cardId }), REFUSED);
  });

  test('a scene that is not there, or is of another project', async () => {
    const [project, foreign] = [await titledProject(database), await titledProject(database)];
    for (const sceneId of [randomUUIDv7(), foreign.first, project.cardId]) {
      const change = narratorChange(project, { person: 'third' }, sceneId);
      await expectNoChange(db, change, { kind: 'refused', reason: 'not_found' });
    }
    expect((await factRows(db, foreign.projectId)).narrators).toEqual([]);
  });

  test('a language the project lacks', async () => {
    const project = await titledProject(database);
    const change = { ...narratorChange(project, { person: 'third' }), language: 'de' };
    await expectNoChange(db, change, { kind: 'refused', reason: 'language_not_in_project' });
  });

  test('a project that has never had a fact: its version stays 0', async () => {
    const projectId = await newProject(database);
    const sceneId = randomUUIDv7();
    await db.insert(scenes).values({ id: sceneId, projectId, key: 'first', position: 0 });
    const source = { changedBy: 'human', authorId: database.userId } as const;
    const write: FactWrite = { fact: 'narrator', sceneId, set: { person: 'third' } };
    const change = humanChange(write, { projectId, source });
    await expectNoChange(db, change, { kind: 'refused', reason: 'no_facts' });
    expect(await factRows(db, projectId)).toMatchObject({ projects: [{ version: 0 }], heads: [] });
  });
});

describe('readNarrator', () => {
  test('gives who narrates the scene, the same whichever language the word was given in', async () => {
    const project = await titledProject(database);
    const { projectId, first, last, otherCardId: characterId } = project;
    const set = { person: 'first', characterId } as const;
    const change = { ...narratorChange(project, set), language: OTHER_LANGUAGE };
    expect(await changeFact(db, change)).toMatchObject({ kind: 'changed' });
    expect(await readNarrator(db, projectId, first)).toEqual({
      person: 'first',
      character: { id: characterId, sourceName: OTHER_CARD_NAME },
      humanFields: ['person', 'characterId'],
    });
    expect(await readNarrator(db, projectId, last)).toBeNull();
  });

  test('gives none for a scene of another project', async () => {
    const [{ project }, foreign] = [await narratedProject(), await titledProject(database)];
    expect(await readNarrator(db, foreign.projectId, project.first)).toBeNull();
  });
});
