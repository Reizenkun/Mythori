import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { TestDatabase } from '../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../test-database/index.ts';
import { changeFact } from '../../store/change.ts';
import type { FactWrite } from '../../types/facts.ts';
import { factRows } from '../fact-rows.ts';
import { LANGUAGE, OTHER_LANGUAGE } from '../new-facts.ts';
import { projectWithLines } from '../project-with-lines.ts';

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
const form = (voice: 'ofMina' | 'ofNarration', value: string | null = '자네') => {
  return (ids: Ids): FactWrite => ({ fact: 'address', id: ids[voice], set: { form: value } });
};

/** A project into two languages. */
async function inTwoLanguages() {
  const project = await projectWithLines(database);
  await project.addOtherLanguage();
  return project;
}

describe('the lines kept with a change', () => {
  test.each<[string, (ids: Ids) => FactWrite, Record<string, LineName[]>]>([
    [
      "a card's gender: said by her or naming her, in every language",
      card({ gender: 'other' }),
      { 'original in ko': SAID_OR_NAMED, 'original in fr': SAID_OR_NAMED },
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
    expect(changes).toMatchObject([{ version: 2, factId: write.id, language, after: write.set }]);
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
