import { randomUUIDv7 } from 'node:crypto';
import type { NarratorPerson } from '@mythori/shared/types/project/facts.ts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { lines, scenes } from '../../../../database/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { changeFact } from '../../../store/change.ts';
import type { FactWrite } from '../../../types/facts.ts';
import { factRows } from '../../fact-rows.ts';
import { idOf } from '../../human-changes.ts';
import { LANGUAGE, OTHER_LANGUAGE } from '../../new-facts.ts';
import { projectWithLines } from '../../projects/project-with-lines.ts';

type Project = Awaited<ReturnType<typeof projectWithLines>>;
type Ids = Project['ids'];
type LineName = Parameters<Project['lineIds']['get']>[0];
type Card = Extract<FactWrite, { fact: 'character' }>['set'];
type Term = Extract<FactWrite, { fact: 'term' }>['set'];

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
}, TEST_DATABASE_TIMEOUT_MS);

afterAll(async () => {
  await database?.close();
}, TEST_DATABASE_TIMEOUT_MS);

// No list has a line that is closed, removed, or said by one the files do not name, nor one that
// holds the term only inside a longer name or term.
const SAID: LineName[] = ['said by her', 'said by her, translated', 'narration said by her'];
const NAMED: LineName[] = ['names her', 'names her otherwise'];
const SAID_OR_NAMED: LineName[] = [...SAID, ...NAMED];
const WITH_TERM: LineName[] = ['holds the term', 'shows the term as its speaker'];
const UNSPOKEN: LineName[] = [...NAMED, "holds her name in another's", 'narration of nothing'];

const card = (set: Card) => {
  return ({ card: id }: Ids): FactWrite => ({ fact: 'character', id, set });
};
const term = (set: Term) => {
  return ({ term: id }: Ids): FactWrite => ({ fact: 'term', id, set });
};
const narrator = (set: Extract<FactWrite, { fact: 'narrator' }>['set']) => {
  return ({ scene: sceneId }: Ids): FactWrite => ({ fact: 'narrator', sceneId, set });
};
const form = (voice: 'ofMina' | 'ofNarration', value: string | null = '자네') => {
  return (ids: Ids): FactWrite => ({ fact: 'address', id: ids[voice], set: { form: value } });
};

/** The original's change of a project into two languages, by the lines it touches in each. */
const inEveryLanguage = (lines: LineName[]) => ({
  'original in ko': lines,
  'original in fr': lines,
});

/** A project into two languages. */
async function inTwoLanguages() {
  const project = await projectWithLines(database);
  await project.addOtherLanguage();
  return project;
}

/** Makes a second scene of the project and moves the narration of nothing there: the scene's id. */
async function moveToAnotherScene({ projectId, lineIds }: Project): Promise<string> {
  const { db } = database;
  const sceneId = randomUUIDv7();
  await db.insert(scenes).values({ id: sceneId, projectId, key: 'another', position: 1 });
  const moved = eq(lines.id, lineIds.get('narration of nothing') ?? '');
  await db.update(lines).set({ sceneId }).where(moved);
  return sceneId;
}

describe('the lines kept with a change', () => {
  test.each<[string, (ids: Ids) => FactWrite, Record<string, LineName[]>]>([
    [
      "a card's gender: said by her or naming her, in every language",
      card({ gender: 'other' }),
      { 'original in ko': SAID_OR_NAMED, 'original in fr': SAID_OR_NAMED },
    ],
    [
      'a card made a role, its gender emptied: as its gender',
      card({ isRole: true, gender: null }),
      inEveryLanguage(SAID_OR_NAMED),
    ],
    ["a card's description: none", card({ description: 'Sells fish.' }), {}],
    ["a card's name", card({ name: '미나코' }), { 'ko in ko': SAID_OR_NAMED }],
    ["a card's note", card({ note: 'laughs once' }), { 'ko in ko': SAID_OR_NAMED }],
    ["a card's manner: only said by her", card({ manner: 'slow' }), { 'ko in ko': SAID }],
    [
      "a term's translation: not what holds it only in a longer name or term",
      term({ target: '포구' }),
      { 'ko in ko': WITH_TERM },
    ],
    ["a term's note", term({ note: 'a small one' }), { 'ko in ko': WITH_TERM }],
    ['what a term names', term({ termKind: 'person' }), inEveryLanguage(WITH_TERM)],
    [
      'whom a term is said of',
      (ids) => term({ bearers: [{ characterId: ids.card }] })(ids),
      inEveryLanguage(WITH_TERM),
    ],
    [
      "a form of a term's translation",
      term({ forms: { female: '여선장' } }),
      { 'ko in ko': WITH_TERM },
    ],
    [
      'who narrates a scene: its narration nobody speaks, in every language',
      narrator({ person: 'third' }),
      inEveryLanguage(UNSPOKEN),
    ],
    // A value that stands already is the human's from then on. A line she says was told her note
    // before, whoever wrote it; one that only names her is told a human's alone.
    ["a card's gender confirmed: none", card({ gender: 'female' }), {}],
    [
      "a card's note confirmed: only naming her",
      card({ note: 'never laughs' }),
      { 'ko in ko': NAMED },
    ],
    [
      "a card's note of a model's emptied: only said by her",
      card({ note: null }),
      { 'ko in ko': SAID },
    ],
    ["a term's note confirmed", term({ note: 'a place' }), { 'ko in ko': WITH_TERM }],
    ['the form of address of a speaker', form('ofMina'), { 'ko in ko': SAID }],
    ['that of lines nobody speaks', form('ofNarration'), { 'ko in ko': UNSPOKEN }],
    [
      'two rows of a card at once: each has its own',
      card({ gender: 'other', manner: 'slow' }),
      {
        'original in ko': SAID_OR_NAMED,
        'original in fr': SAID_OR_NAMED,
        'ko in ko': SAID,
      },
    ],
  ])('%s', async (_, write, touched) => {
    const { ids, changeOf, touchedBy } = await inTwoLanguages();
    const lines = new Set(Object.values(touched).flat()).size;
    const outcome = await changeFact(database.db, changeOf(write(ids)));
    expect(outcome).toMatchObject({ kind: 'changed', version: 2, lines });
    expect(await touchedBy(2)).toEqual(touched);
  });

  test.each<[string, Card, Record<string, LineName[]>]>([
    ['with no gender given: none', { isRole: false }, {}],
    [
      'with the gender of the one person: as its gender',
      { isRole: false, gender: 'other' },
      inEveryLanguage(SAID_OR_NAMED),
    ],
  ])('a card that is a role no more, %s', async (_, set, touched) => {
    const { ids, changeOf, touchedBy } = await inTwoLanguages();
    const asRole = changeOf(card({ isRole: true, gender: null })(ids));
    expect(await changeFact(database.db, asRole)).toMatchObject({ kind: 'changed', version: 2 });
    const lines = new Set(Object.values(touched).flat()).size;
    const outcome = await changeFact(database.db, changeOf(card(set)(ids)));
    expect(outcome).toMatchObject({ kind: 'changed', version: 3, lines });
    expect(await touchedBy(3)).toEqual(touched);
  });

  describe('a card that a title is said of', () => {
    const TITLED = [...SAID_OR_NAMED, ...WITH_TERM];

    /** The project in which the term is of the kind and said of the card: version 2. */
    async function titled(bearer: 'card' | 'otherCard', termKind: 'person' | 'place') {
      const project = await inTwoLanguages();
      const { ids, changeOf } = project;
      const bearers = [{ characterId: ids[bearer] }];
      const change = changeOf(term({ termKind, bearers })(ids));
      expect(await changeFact(database.db, change)).toMatchObject({ kind: 'changed', version: 2 });
      return project;
    }

    test.each<
      [string, 'card' | 'otherCard', 'person' | 'place', (ids: Ids) => FactWrite, LineName[]]
    >([
      [
        'its gender: also what holds the title',
        'card',
        'person',
        card({ gender: 'other' }),
        TITLED,
      ],
      [
        'made a role: also what holds the title',
        'card',
        'person',
        card({ isRole: true, gender: null }),
        TITLED,
      ],
      [
        'its gender, when the term names no person: only its own',
        'card',
        'place',
        card({ gender: 'other' }),
        SAID_OR_NAMED,
      ],
      [
        "its gender, when the title is another's: only its own",
        'otherCard',
        'person',
        card({ gender: 'other' }),
        SAID_OR_NAMED,
      ],
      [
        'the title no person any more: what holds it',
        'card',
        'person',
        term({ termKind: 'place' }),
        WITH_TERM,
      ],
      [
        'the title said of nobody: what holds it',
        'card',
        'person',
        term({ bearers: [] }),
        WITH_TERM,
      ],
    ])('%s', async (_, bearer, termKind, write, lines) => {
      const { ids, changeOf, touchedBy } = await titled(bearer, termKind);
      const outcome = await changeFact(database.db, changeOf(write(ids)));
      expect(outcome).toMatchObject({ kind: 'changed', version: 3, lines: lines.length });
      expect(await touchedBy(3)).toEqual(inEveryLanguage(lines));
    });

    test('its name: only its own', async () => {
      const { ids, changeOf, touchedBy } = await titled('card', 'person');
      await changeFact(database.db, changeOf(card({ name: '미나코' })(ids)));
      expect(await touchedBy(3)).toEqual({ 'ko in ko': SAID_OR_NAMED });
    });
  });

  describe('a card that narrates a scene', () => {
    type Narrator = (ids: Ids) => { person: NarratorPerson; characterId?: string | null };

    const NARRATING: LineName[] = [...SAID_OR_NAMED, "holds her name in another's"];
    const byTheOther: Narrator = ({ otherCard }) => ({ person: 'first', characterId: otherCard });

    /** The project of two scenes, the first narrated by the card, the other as given: version 3. */
    async function narrated(ofOther: Narrator) {
      const project = await inTwoLanguages();
      const { ids, changeOf } = project;
      const other = { ...ids, scene: await moveToAnotherScene(project) };
      const byHer = narrator({ person: 'first', characterId: ids.card })(ids);
      for (const write of [byHer, narrator(ofOther(ids))(other)]) {
        expect(await changeFact(database.db, changeOf(write))).toMatchObject({ kind: 'changed' });
      }
      return project;
    }

    test.each<[string, Narrator, Card]>([
      ["its gender, the other scene another card's", byTheOther, { gender: 'other' }],
      [
        "made a role, its gender emptied, the other scene another card's",
        byTheOther,
        { isRole: true, gender: null },
      ],
      [
        'its gender, the other scene narrated by none of the characters',
        () => ({ person: 'first', characterId: null }),
        { gender: 'other' },
      ],
      [
        'its gender, the other scene in the third person',
        () => ({ person: 'third' }),
        { gender: 'other' },
      ],
    ])('%s: also the narration of its own scene', async (_, ofOther, set) => {
      const { ids, changeOf, touchedBy } = await narrated(ofOther);
      const outcome = await changeFact(database.db, changeOf(card(set)(ids)));
      expect(outcome).toMatchObject({ kind: 'changed', version: 4, lines: NARRATING.length });
      expect(await touchedBy(4)).toEqual(inEveryLanguage(NARRATING));
    });

    test('its name: only its own', async () => {
      const { ids, changeOf, touchedBy } = await narrated(byTheOther);
      await changeFact(database.db, changeOf(card({ name: '미나코' })(ids)));
      expect(await touchedBy(4)).toEqual({ 'ko in ko': SAID_OR_NAMED });
    });

    test('its gender confirmed: none', async () => {
      const { ids, changeOf, keptLines } = await narrated(byTheOther);
      const kept = await keptLines();
      const outcome = await changeFact(database.db, changeOf(card({ gender: 'female' })(ids)));
      expect(outcome).toMatchObject({ kind: 'changed', version: 4, lines: 0 });
      expect(await keptLines()).toBe(kept);
    });
  });

  test('who narrates a scene touches no line of another scene', async () => {
    const { db } = database;
    const project = await projectWithLines(database);
    const { ids, changeOf, touchedBy } = project;
    const sceneId = await moveToAnotherScene(project);
    await changeFact(db, changeOf(narrator({ person: 'third' })({ ...ids, scene: sceneId })));
    await changeFact(db, changeOf(narrator({ person: 'third' })(ids)));
    expect(await touchedBy(2)).toEqual({ 'original in ko': ['narration of nothing'] });
    const others = UNSPOKEN.filter((name) => name !== 'narration of nothing');
    expect(await touchedBy(3)).toEqual({ 'original in ko': others });
  });

  test('a line two changes of one save touch counts once, and has a row for each', async () => {
    const { ids, changeOf, touchedBy, keptLines } = await projectWithLines(database);
    const change = changeOf(card({ gender: 'other', name: '미나코' })(ids));
    const lines = SAID_OR_NAMED.length;
    expect(await changeFact(database.db, change)).toMatchObject({ kind: 'changed', lines });
    expect(await touchedBy(2)).toEqual({
      'original in ko': SAID_OR_NAMED,
      'ko in ko': SAID_OR_NAMED,
    });
    expect(await keptLines()).toBe(2 * lines);
  });

  test('a line touched in two languages counts once, and has a row for each', async () => {
    const { ids, changeOf, touchedBy, keptLines } = await inTwoLanguages();
    const change = changeOf(card({ gender: 'other' })(ids));
    const lines = SAID_OR_NAMED.length;
    expect(await changeFact(database.db, change)).toMatchObject({ kind: 'changed', lines });
    expect(await touchedBy(2)).toEqual({
      'original in ko': SAID_OR_NAMED,
      'original in fr': SAID_OR_NAMED,
    });
    expect(await keptLines()).toBe(2 * lines);
  });

  test('a change of a language writes pairs of that language only', async () => {
    const { ids, changeOf, touchedBy } = await inTwoLanguages();
    const change = changeOf(card({ name: 'Mina' })(ids), OTHER_LANGUAGE);
    expect(await changeFact(database.db, change)).toMatchObject({ kind: 'changed', version: 2 });
    expect(await touchedBy(2)).toEqual({ 'fr in fr': SAID_OR_NAMED });
  });

  test('a change of the original writes pairs of the one language of a project with one', async () => {
    const { ids, changeOf, touchedBy } = await projectWithLines(database);
    const change = changeOf(card({ gender: 'other' })(ids));
    expect(await changeFact(database.db, change)).toMatchObject({ kind: 'changed', version: 2 });
    expect(await touchedBy(2)).toEqual({ 'original in ko': SAID_OR_NAMED });
  });

  // The other language says nothing of a fact yet.
  test.each<[string, (ids: Ids) => FactWrite, string]>([
    ["a term's note of a model's, emptied", term({ note: null }), LANGUAGE],
    ['an empty note of a card, confirmed', card({ note: null }), OTHER_LANGUAGE],
    ['an empty note of a term, confirmed', term({ note: null }), OTHER_LANGUAGE],
    ['no fixed form of address, said where none stood', form('ofMina', null), OTHER_LANGUAGE],
  ])('are none, and the change is kept all the same: %s', async (_, writeOf, language) => {
    const { projectId, ids, changeOf, keptLines } = await inTwoLanguages();
    const write = writeOf(ids);
    const outcome = await changeFact(database.db, changeOf(write, language));
    expect(outcome).toMatchObject({ kind: 'changed', version: 2, lines: 0 });
    const { changes } = await factRows(database.db, projectId);
    expect(changes).toMatchObject([
      { version: 2, factId: idOf(write), language, after: write.set },
    ]);
    expect(await keptLines()).toBe(0);
  });

  test.each<[string, (ids: Ids) => FactWrite]>([
    ['a card confirmed to be one person', card({ isRole: false })],
    [
      'a card with no gender made a role',
      ({ otherCard: id }) => ({ fact: 'character', id, set: { isRole: true } }),
    ],
    ['a term confirmed to be said of nobody', term({ bearers: [] })],
    ['no form for a woman, said where none stood', term({ forms: { female: null } })],
    ['no person who narrates, said where none stood', narrator({ person: null })],
  ])('are none for what tells nothing new: %s', async (_, write) => {
    const { ids, changeOf, keptLines } = await inTwoLanguages();
    const outcome = await changeFact(database.db, changeOf(write(ids)));
    expect(outcome).toMatchObject({ kind: 'changed', version: 2, lines: 0 });
    expect(await keptLines()).toBe(0);
  });

  test('a change that is refused or changes nothing keeps none', async () => {
    const { ids, changeOf, keptLines } = await projectWithLines(database);
    const inNoLanguage = changeOf(card({ name: 'Mina' })(ids), OTHER_LANGUAGE);
    expect(await changeFact(database.db, inNoLanguage)).toMatchObject({ kind: 'refused' });
    const same = changeOf(card({ name: '미나' })(ids));
    expect(await changeFact(database.db, same)).toEqual({ kind: 'unchanged' });
    expect(await keptLines()).toBe(0);
  });
});
