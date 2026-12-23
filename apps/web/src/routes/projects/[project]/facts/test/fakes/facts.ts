import type {
  AddressView,
  CharacterView,
  FactsAnswer,
  TermView,
} from '@mythori/shared/types/project/facts-api.ts';

export const PROJECT_ID = '019a4d6e-2f00-7000-8000-000000000001';

/** An id of its own for each number. */
export function factId(number: number): string {
  return `019a4d6e-2f00-7000-9000-${String(number).padStart(12, '0')}`;
}

/** A card with a name a model gave, and nothing else said of the character. */
export function characterOf(number: number, fields: Partial<CharacterView> = {}): CharacterView {
  return {
    id: factId(number),
    sourceName: `original name ${number}`,
    aliases: [],
    isSpeaker: true,
    isRole: false,
    gender: null,
    description: null,
    name: `name ${number}`,
    manner: null,
    note: null,
    humanFields: [],
    ...fields,
  };
}

/** A term with a translation a model gave. */
export function termOf(number: number, fields: Partial<TermView> = {}): TermView {
  return {
    id: factId(number),
    source: `original term ${number}`,
    termKind: null,
    bearers: [],
    target: `term ${number}`,
    forms: {},
    note: null,
    humanFields: [],
    ...fields,
  };
}

/** The form of address of this voice, given by a model. */
export function addressOf(
  number: number,
  voice: AddressView['voice'],
  fields: Partial<AddressView> = {},
): AddressView {
  return { id: factId(number), voice, form: `form ${number}`, humanFields: [], ...fields };
}

/** The answer of a project translated from Japanese into Brazilian Portuguese, with these facts. */
export function answerOf(facts: Partial<FactsAnswer> = {}): FactsAnswer {
  return {
    project: {
      id: PROJECT_ID,
      name: 'First game',
      sourceLanguage: 'ja',
      targetLanguages: ['pt-BR'],
    },
    language: 'pt-BR',
    version: 1,
    characters: [],
    terms: [],
    addresses: [],
    ...facts,
  };
}
