import { gender } from '@mythori/shared/schemas/project/facts.ts';
import { describe, expect, test } from 'vitest';
import { decisionKey, standing, standingKey } from '../../tools/standing.ts';
import type { CheckFacts, Standing } from '../../types/decisions.ts';

type Card = CheckFacts['characters'][number];
type Term = CheckFacts['terms'][number];
type Narrator = CheckFacts['narrators'][number];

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

/** A bearer of the whole game, or of a stretch when its scenes are given. */
function bearer(
  characterId: string,
  firstSceneId: string | null = null,
  lastSceneId = firstSceneId,
) {
  return { characterId, firstSceneId, lastSceneId };
}

/** What is asked of one term, whose id is `term`: a title with every form when nothing is said. */
function askedOfTerm(values: Partial<Term>): Standing[] {
  const gendered = {
    her: 'female',
    him: 'male',
    them: 'other',
    'not shown': 'not_shown',
    unknown: null,
  } as const;
  const characters = Object.entries(gendered).map(([id, word]): Card => {
    return { ...FULL, id, sourceName: id, gender: word };
  });
  characters.push({ ...FULL, id: 'role', sourceName: 'role', gender: null, isRole: true });
  const every = { male: 'capitaine', female: 'capitaine', other: 'capitaine' };
  const title: Term = {
    id: 'term',
    source: '船長',
    termKind: 'person',
    bearers: [bearer('her')],
    targets: {},
    forms: { fr: every, ko: every },
    humanFields: [],
  };
  const asked = standing(factsOf({ characters, terms: [{ ...title, ...values }] }));
  return asked.filter(({ question }) => question !== 'character_gender');
}

describe('who bears a title', () => {
  test('is asked once for all languages while nobody does', () => {
    const asked = [{ question: 'term_bearer', subject: { factId: 'term' }, language: null }];
    expect(askedOfTerm({ bearers: [] })).toEqual(asked);
    expect(askedOfTerm({ bearers: [], forms: {} })).toEqual(asked);
  });

  test('is not asked when one does, in a stretch of scenes too', () => {
    expect(askedOfTerm({})).toEqual([]);
    expect(askedOfTerm({ bearers: [bearer('her', 'scene')] })).toEqual([]);
  });

  test('is not asked again once a human said it, and that none of the characters does too', () => {
    const humanFields = ['termKind', 'bearers'];
    expect(askedOfTerm({ bearers: [], humanFields })).toEqual([]);
    expect(askedOfTerm({ humanFields })).toEqual([]);
    expect(askedOfTerm({ bearers: [], humanFields: ['termKind'] })).toHaveLength(1);
  });

  test.each(['place', null] as const)('is not asked of a term whose kind is %s', (kind) => {
    expect(askedOfTerm({ termKind: kind, bearers: [] })).toEqual([]);
  });
});

describe('the form of a title for the gender of its bearer', () => {
  const formless = (language: string): Standing => {
    return { question: 'term_form', subject: { factId: 'term' }, language };
  };

  test.each([
    ['her', 'female'],
    ['him', 'male'],
    ['them', 'other'],
  ] as const)('is asked in the one language that lacks it: %s', (who, word) => {
    const { [word]: own, ...others } = { male: 'a', female: 'b', other: 'c' };
    const forms = { fr: { [word]: own }, ko: others };
    expect(askedOfTerm({ bearers: [bearer(who)], forms })).toEqual([formless('ko')]);
  });

  test('is asked in each language when none has it, one that says nothing of the term too', () => {
    expect(askedOfTerm({ forms: { fr: {} } })).toEqual([formless('fr'), formless('ko')]);
  });

  test.each(['not shown', 'unknown', 'role'])('is not asked for a bearer who is %s', (who) => {
    expect(askedOfTerm({ bearers: [bearer(who)], forms: {} })).toEqual([]);
  });

  test('is asked once for bearers of two genders, until it has both', () => {
    const bearers = [bearer('her'), bearer('him', 'scene'), bearer('unknown')];
    const ofKo = (forms: Term['forms'][string]) =>
      askedOfTerm({ bearers, forms: { fr: { male: 'a', female: 'b' }, ko: forms } });
    expect(ofKo({})).toEqual([formless('ko')]);
    expect(ofKo({ female: '여선장' })).toEqual([formless('ko')]);
    expect(ofKo({ female: '여선장', male: '선장' })).toEqual([]);
  });

  test('is not asked of a term of another kind, whoever is kept with it', () => {
    expect(askedOfTerm({ termKind: 'place', forms: {} })).toEqual([]);
  });
});

describe('who narrates a scene', () => {
  const unsaid = { person: null, characterId: null, humanFields: [] };
  const askedOf = (narrators: Narrator[]) => standing(factsOf({ scenes: ['scene'], narrators }));
  const narrated = (values: Partial<Narrator>) =>
    askedOf([{ sceneId: 'scene', ...unsaid, ...values }]);
  const ASKED = [{ question: 'scene_narrator', subject: { sceneId: 'scene' }, language: null }];

  test('is asked while nobody has said it, of each scene by itself', () => {
    expect(askedOf([])).toEqual(ASKED);
    expect(askedOf([{ sceneId: 'another', ...unsaid, person: 'third' }])).toEqual(ASKED);
    expect(narrated({})).toEqual(ASKED);
  });

  test('is asked again when a human took his word back', () => {
    expect(narrated({ humanFields: ['person', 'characterId'] })).toEqual(ASKED);
  });

  test.each(['second', 'third'] as const)('is told by the %s person alone', (person) => {
    expect(narrated({ person })).toEqual([]);
  });

  test('is told by the character of the first person', () => {
    expect(narrated({ person: 'first', characterId: 'card' })).toEqual([]);
  });

  test('is asked of a first person with no character, unless a human said he is none', () => {
    expect(narrated({ person: 'first' })).toEqual(ASKED);
    expect(narrated({ person: 'first', humanFields: ['person'] })).toEqual(ASKED);
    expect(narrated({ person: 'first', humanFields: ['person', 'characterId'] })).toEqual([]);
  });
});

test('every question is asked of a thing of its own kind, whatever else the project has', () => {
  const speakers = [{ id: 'speaker', designation: '客' }];
  const characters = [
    { id: 'card', sourceName: 'ミナ', ...FULL, gender: null, names: {} },
    { id: 'her', sourceName: 'アキ', ...FULL },
  ];
  const title = { source: '船長', termKind: 'person', targets: {}, forms: {} } as const;
  const terms = [
    { id: 'unborne', ...title, bearers: [], humanFields: [] },
    { id: 'borne', ...title, bearers: [bearer('her')], humanFields: [] },
  ];
  const full = { scenes: ['scene'], speakers, characters, terms };
  const asked = standing(factsOf(full));
  expect(asked).toEqual([
    { question: 'speaker_card', subject: { speakerId: 'speaker' }, language: null },
    { question: 'character_gender', subject: { factId: 'card' }, language: null },
    { question: 'term_bearer', subject: { factId: 'unborne' }, language: null },
    { question: 'scene_narrator', subject: { sceneId: 'scene' }, language: null },
    { question: 'character_name', subject: { factId: 'card' }, language: 'fr' },
    { question: 'character_name', subject: { factId: 'card' }, language: 'ko' },
    { question: 'term_form', subject: { factId: 'borne' }, language: 'fr' },
    { question: 'term_form', subject: { factId: 'borne' }, language: 'ko' },
  ]);
  // The type has these questions and no other: a decision of one that is not asked would be
  // settled as answered by the next change of any fact.
  const ofType: Record<Standing['question'], true> = {
    speaker_card: true,
    character_gender: true,
    term_bearer: true,
    scene_narrator: true,
    character_name: true,
    term_form: true,
  };
  expect(new Set(asked.map(({ question }) => question))).toEqual(new Set(Object.keys(ofType)));
});

test('the key of a question is that of its decision, and of no other', () => {
  const asked: [Standing, string][] = [
    [{ question: 'speaker_card', subject: { speakerId: 'a' }, language: null }, 'a'],
    [{ question: 'scene_narrator', subject: { sceneId: 'b' }, language: null }, 'b'],
    [{ question: 'character_gender', subject: { factId: 'c' }, language: null }, 'c'],
    [{ question: 'term_bearer', subject: { factId: 'c' }, language: null }, 'c'],
    [{ question: 'character_name', subject: { factId: 'c' }, language: 'fr' }, 'c'],
    [{ question: 'character_name', subject: { factId: 'c' }, language: 'ko' }, 'c'],
    [{ question: 'character_name', subject: { factId: 'd' }, language: 'ko' }, 'd'],
    [{ question: 'term_form', subject: { factId: 'd' }, language: 'ko' }, 'd'],
  ];
  const keys = asked.map(([question]) => standingKey(question));
  expect(new Set(keys).size).toBe(asked.length);
  const ofDecisions = asked.map(([{ question, language }, subjectId]) =>
    decisionKey({ question, subjectId, language }),
  );
  expect(ofDecisions).toEqual(keys);
});
