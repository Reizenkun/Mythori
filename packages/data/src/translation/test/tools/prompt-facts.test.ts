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

function told(lists: Partial<Omit<FactsView, 'version'>>) {
  return promptFacts({ version: 1, characters: [], terms: [], addresses: [], ...lists });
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
