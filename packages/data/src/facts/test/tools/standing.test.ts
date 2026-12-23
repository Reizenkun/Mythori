import { gender } from '@mythori/shared/schemas/project/facts.ts';
import { describe, expect, test } from 'vitest';
import { decisionKey, standing, standingKey } from '../../tools/standing.ts';
import type { CheckFacts, Standing } from '../../types/decisions.ts';

type Card = CheckFacts['characters'][number];

const LANGUAGES = ['fr', 'ko'];
// A card of whom nothing is asked.
const FULL: Omit<Card, 'id' | 'sourceName'> = {
  aliases: [],
  gender: 'female',
  isRole: false,
  names: { fr: 'Mina', ko: '미나' },
};

/** Facts of a project into two languages; a list not given is empty. */
function factsOf(given: Partial<CheckFacts>): CheckFacts {
  const none = { scenes: [], speakers: [], characters: [], terms: [], narrators: [] };
  return { languages: LANGUAGES, ...none, ...given };
}

/** What is asked of one card, whose id is `card`. */
function askedOfCard(values: Partial<Card>): Standing[] {
  return standing(
    factsOf({ characters: [{ id: 'card', sourceName: 'ミナ', ...FULL, ...values }] }),
  );
}

describe('a speaker', () => {
  const speakers = [
    { id: 'with', designation: 'ミナ' },
    { id: 'without', designation: 'ミナト' },
  ];

  test('is asked for a card when none has his designation for its name', () => {
    const aliases = ['ミナト'];
    const characters = [{ id: 'card', sourceName: 'ミナ', ...FULL, aliases }];
    expect(standing(factsOf({ speakers, characters }))).toEqual([
      { question: 'speaker_card', subject: { speakerId: 'without' }, language: null },
    ]);
  });

  test('is asked for one each in a project with no card; one with neither is asked nothing', () => {
    expect(standing(factsOf({ speakers }))).toEqual([
      { question: 'speaker_card', subject: { speakerId: 'with' }, language: null },
      { question: 'speaker_card', subject: { speakerId: 'without' }, language: null },
    ]);
    expect(standing(factsOf({}))).toEqual([]);
  });
});

describe('the gender of a character', () => {
  test('is asked once for all languages while it is empty', () => {
    expect(askedOfCard({ gender: null })).toEqual([
      { question: 'character_gender', subject: { factId: 'card' }, language: null },
    ]);
  });

  test('is not asked of a role', () => {
    expect(askedOfCard({ gender: null, isRole: true })).toEqual([]);
  });

  test.each(gender.options)('is not asked when it is %s', (word) => {
    expect(askedOfCard({ gender: word })).toEqual([]);
  });
});

describe('the name of a character', () => {
  const nameless = (language: string): Standing => {
    return { question: 'character_name', subject: { factId: 'card' }, language };
  };

  test('is asked in the one language that has none', () => {
    expect(askedOfCard({ names: { fr: null, ko: '미나' } })).toEqual([nameless('fr')]);
    expect(askedOfCard({ names: { fr: 'Mina' } })).toEqual([nameless('ko')]);
  });

  test('is asked in each when none has it, of a role too', () => {
    const both = [nameless('fr'), nameless('ko')];
    expect(askedOfCard({ names: {} })).toEqual(both);
    expect(askedOfCard({ names: { fr: null }, gender: null, isRole: true })).toEqual(both);
  });
});

test('every question is asked of a thing of its own kind, whatever else the project has', () => {
  const speakers = [{ id: 'speaker', designation: '客' }];
  const card = { id: 'card', sourceName: 'ミナ', ...FULL, gender: null, names: {} };
  const term = { id: 'term', source: '船長', termKind: 'person' } as const;
  const terms = [{ ...term, bearers: [], targets: {}, forms: {} }];
  const narrators = [{ sceneId: 'scene', person: null, characterId: null }];
  const full = { scenes: ['scene'], speakers, characters: [card], terms, narrators };
  const asked = standing(factsOf(full));
  expect(asked).toEqual([
    { question: 'speaker_card', subject: { speakerId: 'speaker' }, language: null },
    { question: 'character_gender', subject: { factId: 'card' }, language: null },
    { question: 'character_name', subject: { factId: 'card' }, language: 'fr' },
    { question: 'character_name', subject: { factId: 'card' }, language: 'ko' },
  ]);
  // The type has these questions and no other: a decision of one that is not asked would be
  // settled as answered by the next change of any fact.
  const ofType: Record<Standing['question'], true> = {
    speaker_card: true,
    character_gender: true,
    character_name: true,
  };
  expect(new Set(asked.map(({ question }) => question))).toEqual(new Set(Object.keys(ofType)));
});

test('the key of a question is that of its decision, and of no other', () => {
  // Two are typed over: no code asks them yet, and the table has their decisions already.
  const asked: [Standing, string][] = [
    [{ question: 'speaker_card', subject: { speakerId: 'a' }, language: null }, 'a'],
    [{ question: 'scene_narrator' as never, subject: { sceneId: 'b' }, language: null }, 'b'],
    [{ question: 'character_gender', subject: { factId: 'c' }, language: null }, 'c'],
    [{ question: 'term_bearer' as never, subject: { factId: 'c' }, language: null }, 'c'],
    [{ question: 'character_name', subject: { factId: 'c' }, language: 'fr' }, 'c'],
    [{ question: 'character_name', subject: { factId: 'c' }, language: 'ko' }, 'c'],
    [{ question: 'character_name', subject: { factId: 'd' }, language: 'ko' }, 'd'],
  ];
  const keys = asked.map(([question]) => standingKey(question));
  expect(new Set(keys).size).toBe(asked.length);
  const ofDecisions = asked.map(([{ question, language }, subjectId]) =>
    decisionKey({ question, subjectId, language }),
  );
  expect(ofDecisions).toEqual(keys);
});
