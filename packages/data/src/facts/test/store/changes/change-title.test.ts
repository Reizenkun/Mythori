import { randomUUIDv7 } from 'node:crypto';
import { FACT_TEXT_MAX_CHARACTERS } from '@mythori/shared/schemas/project/facts.ts';
import type { Bearer, TermForms, TermKind } from '@mythori/shared/types/project/facts.ts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Database } from '../../../../database/index.ts';
import { terms } from '../../../../database/index.ts';
import type { TestDatabase } from '../../../../test-database/index.ts';
import { openTestDatabase, TEST_DATABASE_TIMEOUT_MS } from '../../../../test-database/index.ts';
import { changeFact } from '../../../store/change.ts';
import type { FactChange, FactWrite, TermBearer } from '../../../types/facts.ts';
import { expectChanged, expectNoChange } from '../../changed-facts.ts';
import { factRows } from '../../fact-rows.ts';
import { LANGUAGE, OTHER_LANGUAGE } from '../../new-facts.ts';
import { titledProject } from '../../projects/titled-project.ts';

type TermSet = Extract<FactWrite, { fact: 'term' }>['set'];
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

/** The user's change of the title of the project. */
function titleChange(
  { termId, changeOf }: Titled,
  set: TermSet,
  language: string = LANGUAGE,
): FactChange {
  return changeOf({ fact: 'term', id: termId, set }, { language });
}

/** Makes a change the test only starts from. */
async function made(change: FactChange): Promise<void> {
  expect(await changeFact(db, change)).toMatchObject({ kind: 'changed' });
}

/** The bearers as their rows hold them, in the order of their ids. */
function stored(bearers: readonly Bearer[]): TermBearer[] {
  const key = (bearer: TermBearer) => Object.values(bearer).join('|');
  return bearers
    .map(({ characterId, firstSceneId = null, lastSceneId = null }) => {
      return { characterId, firstSceneId, lastSceneId };
    })
    .sort((one, other) => (key(one) < key(other) ? -1 : 1));
}

describe('what a term names', () => {
  test.each<{ name: string; termKind: TermKind | null }>([
    { name: 'is set', termKind: 'person' },
    { name: 'is cleared', termKind: null },
    { name: 'is confirmed as a model set it', termKind: 'place' },
  ])("$name: it is a human's then, for every language", async ({ termKind }) => {
    const project = await titledProject(database);
    const change = titleChange(project, { termKind });
    const told = { language: null, before: { termKind: 'place' }, after: { termKind } };
    await expectChanged(db, change, [{ factId: project.termId, ...told }], ({ terms: [title] }) => {
      return title === undefined
        ? {}
        : { terms: [{ ...title, termKind, humanFields: ['termKind'] }] };
    });
    await expectNoChange(db, change, { kind: 'unchanged' });
  });

  test('is changed with a translation as two changes of one version', async () => {
    const project = await titledProject(database);
    const { termId: factId } = project;
    await expectChanged(
      db,
      titleChange(project, { termKind: 'person', target: '선장' }),
      [
        {
          factId,
          language: null,
          before: { termKind: 'place' },
          after: { termKind: 'person' },
        },
        { factId, language: LANGUAGE, before: { target: '항구' }, after: { target: '선장' } },
      ],
      ({ terms: [title], termTranslations: [row] }) => {
        return title === undefined || row === undefined
          ? {}
          : {
              terms: [{ ...title, termKind: 'person', humanFields: ['termKind'] }],
              termTranslations: [{ ...row, target: '선장', humanFields: ['forbidden', 'target'] }],
            };
      },
    );
  });
});

describe('whom a term is said of', () => {
  const inWholeGame = ({ cardId }: Titled): Bearer[] => [{ characterId: cardId }];
  const inTwoStretches = ({ cardId, first, middle, last }: Titled): Bearer[] => [
    { characterId: cardId, firstSceneId: middle, lastSceneId: last },
    { characterId: cardId, firstSceneId: first, lastSceneId: first },
  ];
  const oneAfterAnother = ({ cardId, otherCardId, first, middle, last }: Titled): Bearer[] => [
    { characterId: otherCardId, firstSceneId: first, lastSceneId: middle },
    { characterId: cardId, firstSceneId: last, lastSceneId: last },
  ];

  test.each<{ name: string; held?: typeof inWholeGame; sent: typeof inWholeGame }>([
    { name: 'one, in the whole game', sent: inWholeGame },
    { name: 'one card in two stretches', sent: inTwoStretches },
    { name: 'two, one after another', sent: oneAfterAnother },
    { name: 'others in the place of the one', held: inWholeGame, sent: oneAfterAnother },
    {
      name: 'one more beside those kept',
      held: inTwoStretches,
      sent: (project) => [...inTwoStretches(project), { characterId: project.otherCardId }],
    },
    { name: 'none any more', held: oneAfterAnother, sent: () => [] },
    { name: 'none, by the word of a human, when nobody had said it', sent: () => [] },
  ])('$name: the list sent takes the place of the whole', async ({ held, sent }) => {
    const project = await titledProject(database);
    const { termId } = project;
    if (held !== undefined) {
      await made(titleChange(project, { bearers: held(project) }));
    }
    const [before, after] = [stored(held?.(project) ?? []), stored(sent(project))];
    const told = { language: null, before: { bearers: before }, after: { bearers: after } };
    await expectChanged(
      db,
      titleChange(project, { bearers: sent(project) }),
      [{ factId: termId, ...told }],
      ({ terms: [title] }) => {
        return title === undefined
          ? {}
          : {
              terms: [{ ...title, humanFields: ['bearers'] }],
              termBearers: after.map((bearer) => ({ termId, ...bearer })),
            };
      },
    );
  });

  test('is not changed by the same list, in another order and with its ends spelt otherwise', async () => {
    const project = await titledProject(database);
    const { otherCardId: characterId } = project;
    const bearers = [...inTwoStretches(project), { characterId }];
    await made(titleChange(project, { bearers }));
    const again = [
      { characterId: characterId.toUpperCase(), firstSceneId: undefined, lastSceneId: undefined },
      ...inTwoStretches(project).reverse(),
    ];
    await expectNoChange(db, titleChange(project, { bearers: again }), { kind: 'unchanged' });
  });

  test("is a human's by the mark alone when he confirms the list that is there", async () => {
    const project = await titledProject(database);
    const { termId: factId } = project;
    const bearers = oneAfterAnother(project);
    await made(titleChange(project, { bearers }));
    await db.update(terms).set({ humanFields: [] }).where(eq(terms.id, factId));
    const change = titleChange(project, { bearers });
    const held = { bearers: stored(bearers) };
    const told = { factId, language: null, before: held, after: held };
    await expectChanged(db, change, [told], ({ terms: [title] }) => {
      return title === undefined ? {} : { terms: [{ ...title, humanFields: ['bearers'] }] };
    });
    await expectNoChange(db, change, { kind: 'unchanged' });
  });

  test('is what was given, though the caller changes its list meanwhile', async () => {
    const project = await titledProject(database);
    const bearers = inWholeGame(project);
    const changing = changeFact(db, titleChange(project, { bearers }));
    Object.assign(bearers[0] ?? {}, { characterId: project.otherCardId });
    bearers.push({ characterId: project.cardId });
    expect(await changing).toMatchObject({ kind: 'changed' });
    const { termBearers } = await factRows(db, project.projectId);
    expect(termBearers).toMatchObject(stored(inWholeGame(project)));
  });

  test.each<[string, (project: Titled, foreign: Titled) => Bearer]>([
    ['a card that is not there', () => ({ characterId: randomUUIDv7() })],
    ['a card of another project', (_, { cardId }) => ({ characterId: cardId })],
    ['a term in the place of a card', ({ termId }) => ({ characterId: termId })],
    [
      'a first scene of another project',
      ({ cardId, last }, { first }) => {
        return { characterId: cardId, firstSceneId: first, lastSceneId: last };
      },
    ],
    [
      'a last scene that is not there',
      ({ cardId, first }) => {
        return { characterId: cardId, firstSceneId: first, lastSceneId: randomUUIDv7() };
      },
    ],
    [
      'a stretch that ends before it begins, by the positions of its scenes',
      ({ cardId, first, middle }) => {
        return { characterId: cardId, firstSceneId: middle, lastSceneId: first };
      },
    ],
    [
      'a stretch that ends before it begins, by the ids of two scenes of one position',
      ({ cardId, middle, last }) => {
        return { characterId: cardId, firstSceneId: last, lastSceneId: middle };
      },
    ],
    ['the same bearer twice', ({ otherCardId }) => ({ characterId: otherCardId })],
  ])('is refused with %s, whatever stands beside it', async (_, wrongOf) => {
    const [project, foreign] = [await titledProject(database), await titledProject(database)];
    await made(titleChange(project, { bearers: inTwoStretches(project) }));
    const wrong = wrongOf(project, foreign);
    const bearers = [{ characterId: project.otherCardId }, wrong];
    const change = titleChange(project, { termKind: 'person', bearers, target: '선장' });
    await expectNoChange(db, change, REFUSED);
  });

  test('is refused with more bearers than a list of a fact holds', async () => {
    const project = await titledProject(database);
    await made(titleChange(project, { bearers: inWholeGame(project) }));
    const bearers = Array.from({ length: 101 }, () => ({ characterId: randomUUIDv7() }));
    await expectNoChange(db, titleChange(project, { bearers }), REFUSED);
  });
});

describe('the forms of a translation', () => {
  /** What the change says of the row it changes: each form is a field of its own. */
  test.each<{
    name: string;
    held?: TermForms;
    sent: TermForms;
    before: object;
    after: object;
    forms: object;
    humanFields: string[];
  }>([
    {
      name: 'the first is set',
      sent: { female: '여선장' },
      before: { 'forms.female': null },
      after: { 'forms.female': '여선장' },
      forms: { female: '여선장' },
      humanFields: ['forbidden', 'forms.female'],
    },
    {
      name: 'a second leaves the first as it is',
      held: { female: '여선장' },
      sent: { other: '선장님' },
      before: { 'forms.other': null },
      after: { 'forms.other': '선장님' },
      forms: { female: '여선장', other: '선장님' },
      humanFields: ['forbidden', 'forms.female', 'forms.other'],
    },
    {
      name: 'one is changed and one is taken away',
      held: { male: '선장', female: '여선장' },
      sent: { male: null, female: '여자 선장' },
      before: { 'forms.male': '선장', 'forms.female': '여선장' },
      after: { 'forms.male': null, 'forms.female': '여자 선장' },
      forms: { female: '여자 선장' },
      humanFields: ['forbidden', 'forms.male', 'forms.female'],
    },
    {
      name: 'none is to be there, by the word of a human, when nobody had said it',
      sent: { male: null },
      before: { 'forms.male': null },
      after: { 'forms.male': null },
      forms: {},
      humanFields: ['forbidden', 'forms.male'],
    },
  ])('$name', async ({ held, sent, before, after, forms, humanFields }) => {
    const project = await titledProject(database);
    if (held !== undefined) {
      await made(titleChange(project, { forms: held }));
    }
    const change = titleChange(project, { forms: sent });
    const told = {
      factId: project.termId,
      language: LANGUAGE,
      before: { ...before },
      after: { ...after },
    };
    await expectChanged(db, change, [told], ({ termTranslations: [row] }) => {
      return row === undefined ? {} : { termTranslations: [{ ...row, forms, humanFields }] };
    });
    await expectNoChange(db, change, { kind: 'unchanged' });
  });

  test('in a language that said nothing of the term make its row, beside that of the first', async () => {
    const project = await titledProject(database);
    const { projectId, termId } = project;
    await made(titleChange(project, { forms: { female: '여선장' } }));
    await expectChanged(
      db,
      titleChange(project, { forms: { female: 'capitaine' } }, OTHER_LANGUAGE),
      [
        {
          factId: termId,
          language: OTHER_LANGUAGE,
          before: null,
          after: { 'forms.female': 'capitaine' },
        },
      ],
      ({ termTranslations }) => {
        const row = {
          projectId,
          termId,
          language: OTHER_LANGUAGE,
          target: null,
          forms: { female: 'capitaine' },
          forbidden: [],
          note: null,
          humanFields: ['forms.female'],
        };
        return { termTranslations: [row, ...termTranslations] };
      },
    );
  });

  test('are kept when another field of the row is changed, and change with it as one', async () => {
    const project = await titledProject(database);
    const { projectId, termId: factId } = project;
    await made(titleChange(project, { forms: { female: '여선장' } }));
    await made(titleChange(project, { note: 'of the ship' }));
    const { termTranslations } = await factRows(db, projectId);
    expect(termTranslations).toMatchObject([{ forms: { female: '여선장' }, note: 'of the ship' }]);
    const outcome = await changeFact(
      db,
      titleChange(project, { target: '선장', forms: { female: null } }),
    );
    expect(outcome).toMatchObject({
      kind: 'changed',
      changes: [
        {
          factId,
          language: LANGUAGE,
          before: { target: '항구', 'forms.female': '여선장' },
          after: { target: '선장', 'forms.female': null },
        },
      ],
    });
  });

  // Typed as never: the type would refuse two of them before the change could.
  test.each<[string, TermForms]>([
    ['a key outside the three', { not_shown: '선장' } as never],
    ['a value that is no text', { female: ['여선장'] } as never],
    ['a null character', { female: 'a\u0000b' }],
    ['a blank text', { female: ' \n' }],
    ['a text that is too long', { female: '字'.repeat(FACT_TEXT_MAX_CHARACTERS + 1) }],
  ])('are refused with %s, and the row stays as it was', async (_, forms) => {
    const project = await titledProject(database);
    await made(titleChange(project, { forms: { female: '여선장' } }));
    await expectNoChange(db, titleChange(project, { forms: { male: '선장', ...forms } }), REFUSED);
  });
});
