import type { Gender } from '@mythori/shared/types/project/facts.ts';
import { describe, expect, test } from 'vitest';
import type { FactsView } from '../../../facts/index.ts';
import { namesIn } from '../../tools/names-in.ts';
import { promptFacts } from '../../tools/prompt-facts.ts';

type CharacterView = FactsView['characters'][number];
type TermView = FactsView['terms'][number];
type AddressView = FactsView['addresses'][number];

const NEVER_SHOWN = 'the game never shows their gender: word every line so that no form shows one';

function aCard(fields: Partial<CharacterView> = {}): CharacterView {
  return {
    id: 'card-1',
    sourceName: 'Mira',
    aliases: [],
    isSpeaker: true,
    isRole: false,
    gender: null,
    description: null,
    name: 'Mira-target',
    manner: null,
    note: null,
    humanFields: [],
    ...fields,
  };
}

function aTerm(fields: Partial<TermView> = {}): TermView {
  return {
    id: 'term-1',
    source: 'Tower',
    termKind: null,
    bearers: [],
    target: 'Tower-target',
    forms: {},
    note: null,
    humanFields: [],
    ...fields,
  };
}

/** The form the speaker of the card, or the lines of the kind, keep. */
function aForm(
  voice: 'Mira' | 'narration' | 'system',
  form: string | null,
  humanFields: string[] = [],
): AddressView {
  const isCard = voice === 'Mira';
  return {
    id: `address of ${voice}`,
    voice: isCard ? { speakerId: 'card-1', sourceName: voice } : { lineKind: voice },
    form,
    humanFields,
  };
}

const SCENES = ['before', 'here', 'after'];

/** What a request for lines of the scene `here` tells. */
function told(lists: Partial<Omit<FactsView, 'version'>>) {
  const facts = { version: 1, characters: [], terms: [], addresses: [], ...lists };
  return promptFacts(facts, 'here', new Map(SCENES.map((id, place) => [id, place])));
}

/** A card with every part of a note; its description is told to no translator. */
const FULL = aCard({
  aliases: ['Captain'],
  gender: 'female',
  description: 'Commands the ship.',
  manner: 'short sentences',
  note: 'never laughs',
});

describe('the facts of the game as a request tells them', () => {
  test('a character has its names and, where it speaks, each part of its note in order', () => {
    const { names } = told({ characters: [FULL], addresses: [aForm('Mira', 'du')] });
    expect(names).toEqual([
      {
        kind: 'character',
        source: 'Mira',
        aliases: ['Captain'],
        target: 'Mira-target',
        note: 'female; short sentences; never laughs; says «du» to one person they speak to',
        mentionNote: 'female',
      },
    ]);
  });

  test("a character the lines only name has a human's note there, not a model's", () => {
    const byHuman = { ...FULL, humanFields: ['note'] };
    expect(told({ characters: [byHuman] }).names[0]?.mentionNote).toBe('female; never laughs');
    const otherByHuman = { ...FULL, humanFields: ['gender', 'manner'] };
    expect(told({ characters: [otherByHuman] }).names[0]?.mentionNote).toBe('female');
  });

  test.each<[Gender | null, string | null]>([
    ['male', 'male'],
    ['female', 'female'],
    ['other', 'non-binary'],
    ['not_shown', NEVER_SHOWN],
    [null, null],
  ])('the gender %s is told as %s in both notes', (gender, word) => {
    const { names } = told({ characters: [aCard({ gender })] });
    expect(names[0]).toMatchObject({ note: word, mentionNote: word });
  });

  test("a term has its note only when it is a human's", () => {
    const terms = [
      aTerm({ note: 'not a castle', humanFields: ['note'] }),
      aTerm({ id: 'term-2', source: 'Gate', note: 'a place', humanFields: ['target'] }),
    ];
    const common = { kind: 'term', aliases: [], mentionNote: null };
    expect(told({ terms }).names).toEqual([
      { ...common, source: 'Tower', target: 'Tower-target', note: 'not a castle' },
      { ...common, source: 'Gate', target: 'Tower-target', note: null },
    ]);
  });

  /** Bears the title in the scenes from the first to the last, or in the whole game. */
  const bearing = (characterId: string, first: string | null = null, last = first) => {
    return { characterId, sourceName: characterId, firstSceneId: first, lastSceneId: last };
  };
  test.each<[string, Partial<TermView>, string | null]>([
    ['said of nobody has its translation', {}, 'Keeper-target'],
    ['has the form of its one bearer', { bearers: [bearing('Ann')] }, 'Keeper-female'],
    [
      'has the form of two bearers of one gender',
      { bearers: [bearing('Ann'), bearing('Eve')] },
      'Keeper-female',
    ],
    [
      'has its translation for a man and a woman',
      { bearers: [bearing('Ann'), bearing('Tom')] },
      'Keeper-target',
    ],
    ['has it when no form is of the gender', { bearers: [bearing('Sam')] }, 'Keeper-target'],
    ['has it when the gender is not known', { bearers: [bearing('Kit')] }, 'Keeper-target'],
    [
      'has it when one gender of two is not known',
      { bearers: [bearing('Ann'), bearing('Kit')] },
      'Keeper-target',
    ],
    ['has it when the game never shows the gender', { bearers: [bearing('Fox')] }, 'Keeper-target'],
    ['has it when a bearer has no card', { bearers: [bearing('Zoe')] }, 'Keeper-target'],
    [
      'has the form of the one who bears it here, by the order of the scenes',
      { bearers: [bearing('Tom', 'before'), bearing('Ann', 'here', 'after')] },
      'Keeper-female',
    ],
    [
      'has its translation when nobody bears it here',
      { bearers: [bearing('Ann', 'after')] },
      'Keeper-target',
    ],
    [
      'has its form without a translation',
      { bearers: [bearing('Tom')], target: null },
      'Keeper-male',
    ],
    ['names no person: no form', { termKind: 'place', bearers: [bearing('Ann')] }, 'Keeper-target'],
    [
      'nobody said what it names: no form',
      { termKind: null, bearers: [bearing('Ann')] },
      'Keeper-target',
    ],
  ])('a title %s', (_, fields, target) => {
    const genders = { Ann: 'female', Eve: 'female', Tom: 'male', Sam: 'other', Kit: null } as const;
    const characters = Object.entries({ ...genders, Fox: 'not_shown' as const }).map(
      ([id, gender]) => aCard({ id, sourceName: id, gender }),
    );
    const forms = { male: 'Keeper-male', female: 'Keeper-female' };
    const title = aTerm({ source: 'Keeper', target: 'Keeper-target', termKind: 'person', forms });
    const { names } = told({ characters, terms: [{ ...title, ...fields }] });
    expect(names.at(-1)).toEqual({
      kind: 'term',
      source: 'Keeper',
      aliases: [],
      target,
      note: null,
      mentionNote: null,
    });
  });

  test('a term without a translation is not listed', () => {
    const { names } = told({
      terms: [aTerm({ target: null, note: 'a place', humanFields: ['note'] })],
    });
    const line = { source: 'The Tower fell.', speaker: null, speakerDisplay: null };
    expect(namesIn(names, [line]).glossary).toEqual([]);
  });

  test('the kinds of lines nobody speaks have their forms apart from the names', () => {
    const addresses = [aForm('narration', 'du'), aForm('system', 'Sie')];
    expect(told({ addresses })).toEqual({
      names: [],
      unspoken: { narration: 'du', system: 'Sie' },
    });
  });

  test('a voice with an empty form gets no note, whoever left it empty', () => {
    const addresses = [aForm('Mira', null, ['form']), aForm('narration', null)];
    const { names, unspoken } = told({ characters: [aCard()], addresses });
    expect(names[0]?.note).toBeNull();
    expect(unspoken).toEqual({});
  });
});
