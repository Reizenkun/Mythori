import { randomUUIDv7 } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import {
  characters,
  characterTranslations,
  facts,
  sceneNarrators,
  scenes,
  speakers,
  termBearers,
  terms,
  termTranslations,
} from '../../../../database/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { createFactsIn } from '../../../store/create.ts';
import { readCheckFactsIn } from '../../../store/decisions/check-facts.ts';
import {
  LANGUAGE,
  newCharacter,
  newFacts,
  newProject,
  newTerm,
  OTHER_LANGUAGE,
} from '../../new-facts.ts';

let database: TestDatabase;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

/** Two new ids, the lesser first: what is read stands by its ids. */
function twoIds(): [string, string] {
  const [one, two] = [randomUUIDv7(), randomUUIDv7()];
  return one < two ? [one, two] : [two, one];
}

/** Everything the questions are decided by, in a new project into two languages. */
async function fullProject() {
  const projectId = await newProject(database);
  const [earlyId, lateId] = twoIds();
  // The later id stands first: the scenes go by their positions.
  await db.insert(scenes).values([
    { id: earlyId, projectId, key: 'second', position: 1 },
    { id: lateId, projectId, key: 'first', position: 0 },
  ]);
  const speakerIds = twoIds();
  await db.insert(speakers).values([
    { id: speakerIds[0], projectId, designation: 'ミナ' },
    { id: speakerIds[1], projectId, designation: '客' },
  ]);
  const [minaId, crowdId] = twoIds();
  const [titleId, portId] = twoIds();
  const mina = { id: minaId, sourceName: 'ミナ', aliases: ['みー'], name: '미나' };
  const title = { id: titleId, source: '船長', termKind: 'person', target: '선장' } as const;
  const made = newFacts(projectId, {
    characters: [
      newCharacter({ ...mina, gender: 'female' }),
      newCharacter({ id: crowdId, sourceName: '客' }),
    ],
    terms: [newTerm(title), newTerm({ id: portId })],
  });
  await db.transaction((transaction) => createFactsIn(transaction, made));
  await db.update(characters).set({ isRole: true }).where(eq(characters.id, crowdId));
  const inOther = { projectId, language: OTHER_LANGUAGE };
  await db.insert(characterTranslations).values([
    { ...inOther, characterId: minaId, name: 'Mina' },
    { ...inOther, characterId: crowdId, note: 'a voice' },
  ]);
  // The marks of the term's own row are read, and not those of a translation.
  await db
    .update(terms)
    .set({ humanFields: ['bearers'] })
    .where(eq(terms.id, titleId));
  const translated = { forms: { female: 'la capitaine' }, humanFields: ['forms.female'] };
  await db.insert(termTranslations).values({ ...inOther, termId: titleId, ...translated });
  const bearerIds = twoIds();
  const stretch = { firstSceneId: lateId, lastSceneId: earlyId };
  await db.insert(termBearers).values([
    { id: bearerIds[0], projectId, termId: titleId, characterId: minaId },
    { id: bearerIds[1], projectId, termId: titleId, characterId: crowdId, ...stretch },
  ]);
  const narrator = { id: randomUUIDv7(), projectId };
  await db.insert(facts).values({ ...narrator, kind: 'narrator' });
  const told = { sceneId: earlyId, person: 'first', characterId: minaId } as const;
  const marked = { ...told, humanFields: ['person'] };
  await db.insert(sceneNarrators).values({ ...narrator, ...marked });
  return { projectId, sceneIds: [lateId, earlyId], speakerIds, minaId, crowdId, titleId, portId };
}

test("the facts of a project are read whole, in all its languages, and no other project's", async () => {
  await fullProject();
  const full = await fullProject();
  await fullProject();
  const { projectId, sceneIds, speakerIds, minaId, crowdId, titleId, portId } = full;
  expect(await readCheckFactsIn(db, projectId)).toEqual({
    languages: [OTHER_LANGUAGE, LANGUAGE],
    scenes: sceneIds,
    speakers: [
      { id: speakerIds[0], designation: 'ミナ' },
      { id: speakerIds[1], designation: '客' },
    ],
    characters: [
      {
        id: minaId,
        sourceName: 'ミナ',
        aliases: ['みー'],
        gender: 'female',
        isRole: false,
        names: { [LANGUAGE]: '미나', [OTHER_LANGUAGE]: 'Mina' },
      },
      {
        id: crowdId,
        sourceName: '客',
        aliases: [],
        gender: null,
        isRole: true,
        names: { [OTHER_LANGUAGE]: null },
      },
    ],
    terms: [
      {
        id: titleId,
        source: '船長',
        termKind: 'person',
        bearers: [
          { characterId: minaId, firstSceneId: null, lastSceneId: null },
          { characterId: crowdId, firstSceneId: sceneIds[0], lastSceneId: sceneIds[1] },
        ],
        targets: { [LANGUAGE]: '선장', [OTHER_LANGUAGE]: null },
        forms: { [LANGUAGE]: {}, [OTHER_LANGUAGE]: { female: 'la capitaine' } },
        humanFields: ['bearers'],
      },
      {
        id: portId,
        source: '港',
        termKind: null,
        bearers: [],
        targets: {},
        forms: {},
        humanFields: [],
      },
    ],
    narrators: [
      { sceneId: sceneIds[1], person: 'first', characterId: minaId, humanFields: ['person'] },
    ],
  });
});

test('a project with nothing but its languages has empty lists', async () => {
  const projectId = await newProject(database);
  expect(await readCheckFactsIn(db, projectId)).toEqual({
    languages: [OTHER_LANGUAGE, LANGUAGE],
    scenes: [],
    speakers: [],
    characters: [],
    terms: [],
    narrators: [],
  });
});
