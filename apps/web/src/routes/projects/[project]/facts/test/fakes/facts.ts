import type {
  AddressView,
  ChangesAnswer,
  ChangeView,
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

/** A human's change of the fact into this language's values, which touches lines. */
export function changeOf(version: number, fields: Partial<ChangeView> = {}): ChangeView {
  return {
    version,
    at: Date.UTC(2026, 11, version, 12),
    changedBy: 'human',
    rows: [
      {
        changeId: factId(9_000 + version),
        factId: factId(version),
        fact: 'term',
        label: `original term ${version}`,
        sceneId: null,
        language: 'pt-BR',
        before: { target: 'before' },
        after: { target: 'after' },
      },
    ],
    lines: 3,
    waiting: 2,
    waitingKept: 1,
    ...fields,
  };
}

/** The answer with these changes of the same project. */
export function changesOf(changes: ChangeView[] = []): ChangesAnswer {
  const { project, language } = answerOf();
  return { project, language, changes };
}
