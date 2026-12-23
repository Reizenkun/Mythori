import { randomUUIDv7 } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../database/index.ts';
import { speakers, terms } from '../../../database/index.ts';
import type { TestDatabase } from '../../../test-database/index.ts';
import {
  HELD_TEST_TIMEOUT_MS,
  heldLock,
  openTestDatabase,
  TEST_DATABASE_TIMEOUT_MS,
  untilWaiting,
} from '../../../test-database/index.ts';
import { changeFact } from '../../store/change.ts';
import { createFactsIn } from '../../store/create.ts';
import { readFacts } from '../../store/read.ts';
import type { FactsView, NewFacts } from '../../types/facts.ts';
import {
  fullFacts,
  LANGUAGE,
  newAddress,
  newCharacter,
  newFacts,
  newProject,
  newTerm,
  OTHER_LANGUAGE,
} from '../new-facts.ts';
import { OTHER_CARD_NAME, titledProject } from '../projects/titled-project.ts';

const NO_FACTS: FactsView = { version: 0, characters: [], terms: [], addresses: [] };

let database: TestDatabase;
let db: Database;

beforeAll(async () => {
  database = await openTestDatabase();
  db = database.db;
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

async function create(given: NewFacts): Promise<void> {
  const outcome = await db.transaction((transaction) => createFactsIn(transaction, given));
  expect(outcome).toMatchObject({ kind: 'created' });
}

describe('the facts of a project', () => {
  test('are none, of version 0, before the first is made, or for a project that is not there', async () => {
    const projectId = await newProject(database);
    // Those of another project are not among them.
    await create(fullFacts(await newProject(database)));
    expect(await readFacts(db, projectId, LANGUAGE)).toEqual(NO_FACTS);
    expect(await readFacts(db, randomUUIDv7(), LANGUAGE)).toEqual(NO_FACTS);
  });

  test('are read with every field, the marks of a human of both rows together', async () => {
    const projectId = await newProject(database);
    const given = fullFacts(projectId);
    await create(given);
    const [card, term, [ofSpeaker, ofKind]] = [
      given.characters[0],
      given.terms[0],
      given.addresses,
    ];
    expect(await readFacts(db, projectId, LANGUAGE)).toEqual({
      version: 1,
      characters: [{ ...card, isSpeaker: false, isRole: false, humanFields: ['gender', 'name'] }],
      terms: [
        {
          id: term?.id,
          source: '港',
          termKind: 'place',
          bearers: [],
          target: '항구',
          forms: {},
          note: 'the old one',
          humanFields: ['termKind', 'target', 'note'],
        },
      ],
      addresses: [
        {
          id: ofSpeaker?.id,
          voice: { speakerId: card?.id, sourceName: '灯台守' },
          form: '자네',
          humanFields: ['form'],
        },
        { id: ofKind?.id, voice: { lineKind: 'narration' }, form: '당신', humanFields: [] },
      ],
    });
  });

  test('are read in a language that says nothing of them with what the original says alone', async () => {
    const projectId = await newProject(database);
    const given = fullFacts(projectId);
    await create(given);
    const [card, term, [ofSpeaker, ofKind]] = [
      given.characters[0],
      given.terms[0],
      given.addresses,
    ];
    const unsaid = { form: null, humanFields: [] };
    expect(await readFacts(db, projectId, OTHER_LANGUAGE)).toEqual({
      version: 1,
      characters: [
        {
          ...card,
          isSpeaker: false,
          isRole: false,
          name: null,
          manner: null,
          note: null,
          humanFields: ['gender'],
        },
      ],
      terms: [
        {
          id: term?.id,
          source: '港',
          termKind: 'place',
          bearers: [],
          target: null,
          forms: {},
          note: null,
          humanFields: ['termKind'],
        },
      ],
      addresses: [
        {
          id: ofSpeaker?.id,
          voice: { speakerId: card?.id, sourceName: '灯台守' },
          ...unsaid,
        },
        { id: ofKind?.id, voice: { lineKind: 'narration' }, ...unsaid },
      ],
    });
  });

  test('stand in their order, whatever the order they were made in', async () => {
    const projectId = await newProject(database);
    const ann = newCharacter({ sourceName: 'Ann' });
    const bo = newCharacter({ sourceName: 'Bo' });
    const cy = newCharacter({ sourceName: 'Cy' });
    const mills = [newTerm({ source: 'mill' }), newTerm({ source: 'mill' })];
    const millIds = mills.map(({ id }) => id).sort();
    const voices = [
      { lineKind: 'system' },
      { speakerId: cy.id },
      { lineKind: 'choice' },
      { speakerId: ann.id },
    ] as const;
    await create(
      newFacts(projectId, {
        characters: [cy, ann, bo],
        // The later id first.
        terms: [
          newTerm({ source: 'pier' }),
          ...mills.toSorted((one, other) => (one.id < other.id ? 1 : -1)),
        ],
        addresses: voices.map((voice) => newAddress({ voice })),
      }),
    );
    const read = await readFacts(db, projectId, LANGUAGE);
    expect(read.characters.map(({ sourceName }) => sourceName)).toEqual(['Ann', 'Bo', 'Cy']);
    expect(read.terms.map(({ source }) => source)).toEqual(['mill', 'mill', 'pier']);
    expect(read.terms.slice(0, 2).map(({ id }) => id)).toEqual(millIds);
    expect(read.addresses.map(({ voice }) => voice)).toEqual([
      { speakerId: ann.id, sourceName: 'Ann' },
      { speakerId: cy.id, sourceName: 'Cy' },
      { lineKind: 'choice' },
      { lineKind: 'system' },
    ]);
  });

  test("tell a term's bearers by name, and the forms and marks of the language asked for", async () => {
    const project = await titledProject(database);
    const { projectId, termId, cardId, otherCardId, first, middle, last } = project;
    const bearers = [
      { characterId: cardId, firstSceneId: middle, lastSceneId: last },
      { characterId: cardId, firstSceneId: first, lastSceneId: first },
      { characterId: cardId },
      { characterId: otherCardId, firstSceneId: middle, lastSceneId: middle },
    ];
    const forms = { female: '여선장', male: '선장' };
    const change = project.changeOf({ fact: 'term', id: termId, set: { bearers, forms } });
    expect(await changeFact(db, change)).toMatchObject({ kind: 'changed' });
    // By the names of the cards; a card's whole game first, then in the order of the scenes.
    const shown = [
      {
        characterId: otherCardId,
        sourceName: OTHER_CARD_NAME,
        firstSceneId: middle,
        lastSceneId: middle,
      },
      ...[
        [null, null],
        [first, first],
        [middle, last],
      ].map(([firstSceneId, lastSceneId]) => {
        return { characterId: cardId, sourceName: '灯台守', firstSceneId, lastSceneId };
      }),
    ];
    expect((await readFacts(db, projectId, LANGUAGE)).terms).toEqual([
      expect.objectContaining({
        bearers: shown,
        forms,
        humanFields: ['bearers', 'forbidden', 'forms.male', 'forms.female'],
      }),
    ]);
    expect((await readFacts(db, projectId, OTHER_LANGUAGE)).terms).toEqual([
      expect.objectContaining({ bearers: shown, forms: {}, humanFields: ['bearers'] }),
    ]);
  });

  test('tell a card whose name is a speaker of the project from one that is not', async () => {
    const [projectId, otherProjectId] = [await newProject(database), await newProject(database)];
    await db.insert(speakers).values([
      { id: randomUUIDv7(), projectId, designation: 'Ann' },
      { id: randomUUIDv7(), projectId: otherProjectId, designation: 'Bo' },
    ]);
    const cards = [
      newCharacter({ sourceName: 'Ann' }),
      // A speaker of another project, and one the project's own card has only for another name.
      newCharacter({ sourceName: 'Bo', aliases: ['Ann'] }),
    ];
    await create(newFacts(projectId, { characters: cards }));
    const { characters } = await readFacts(db, projectId, LANGUAGE);
    expect(characters.map(({ sourceName, isSpeaker }) => ({ sourceName, isSpeaker }))).toEqual([
      { sourceName: 'Ann', isSpeaker: true },
      { sourceName: 'Bo', isSpeaker: false },
    ]);
  });

  test('are of one moment with their version, though more are written between the reads', {
    timeout: HELD_TEST_TIMEOUT_MS,
  }, async () => {
    const projectId = await newProject(database);
    const held = heldLock(db, async (transaction) => {
      await transaction.execute(sql`lock table ${terms} in access exclusive mode`);
      return await createFactsIn(transaction, fullFacts(projectId));
    });
    let reading: Promise<FactsView> | undefined;
    try {
      expect(await held.locked).toEqual({ kind: 'created', version: 1 });
      // It reads the version and the cards, and then waits for the terms.
      reading = readFacts(db, projectId, LANGUAGE);
      await untilWaiting(held, reading);
      held.release();
      await held.done;
      expect(await reading).toEqual(NO_FACTS);
      expect(await readFacts(db, projectId, LANGUAGE)).toMatchObject({ version: 1, terms: [{}] });
    } finally {
      held.release();
      await Promise.allSettled([held.done, reading]);
    }
  });
});
