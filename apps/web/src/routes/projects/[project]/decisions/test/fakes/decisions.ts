import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
import type { FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';

export const PROJECT_ID = '019a4d6e-2f00-7000-8000-000000000001';

/** An id of its own for each number. */
export function idOf(number: number): string {
  return `019a4d6e-2f00-7000-9000-${String(number).padStart(12, '0')}`;
}

const LINES = { lines: 3, languages: [{ language: 'pt-BR', translated: 2, byHuman: 1 }] };

/** A character about whom the program asks: the card of this number, with nothing said of it. */
function cardOf(number: number) {
  return {
    id: idOf(number),
    sourceName: `original name ${number}`,
    gender: null,
    isRole: false,
    name: null,
  };
}

/** The question about the gender of the character of this number, who has a translated name. */
export function genderRow(number: number, fields: Partial<DecisionRow> = {}): DecisionRow {
  return {
    id: idOf(1_000 + number),
    question: 'character_gender',
    language: null,
    ...LINES,
    character: { ...cardOf(number), name: `name ${number}` },
    ...fields,
  };
}

/** The question about the character's name in the language. */
export function nameRow(number: number, language = 'pt-BR'): DecisionRow {
  return {
    id: idOf(2_000 + number),
    question: 'character_name',
    language,
    lines: 3,
    languages: [{ language, translated: 2, byHuman: 1 }],
    character: cardOf(number),
  };
}

/** The question about a speaker who has no card. */
export function speakerRow(number: number): DecisionRow {
  return {
    id: idOf(3_000 + number),
    question: 'speaker_card',
    language: null,
    ...LINES,
    speaker: { id: idOf(number), designation: `speaker ${number}` },
  };
}

type Term = NonNullable<DecisionRow['term']>;

/** A title translated as "title" and its number, said of a man and a woman. */
function titleOf(number: number, fields: Partial<Term>): Term {
  return {
    id: idOf(number),
    source: `original title ${number}`,
    target: `title ${number}`,
    bearers: [
      { characterId: idOf(1), sourceName: 'original name 1', gender: 'male' },
      { characterId: idOf(2), sourceName: 'original name 2', gender: 'female' },
    ],
    missingForms: ['male', 'female'],
    ...fields,
  };
}

/** The question whom the title of this number is said of. */
export function bearerRow(number: number): DecisionRow {
  return {
    id: idOf(4_000 + number),
    question: 'term_bearer',
    language: null,
    ...LINES,
    term: titleOf(number, { bearers: [], missingForms: [] }),
  };
}

/** The question about the forms of the title in the language. */
export function formRow(
  number: number,
  fields: Partial<Term> = {},
  language = 'pt-BR',
): DecisionRow {
  return {
    id: idOf(5_000 + number),
    question: 'term_form',
    language,
    lines: 3,
    languages: [{ language, translated: 2, byHuman: 1 }],
    term: titleOf(number, fields),
  };
}

/** The question who narrates the scene of this number. */
export function narratorRow(number: number, title: string | null = `Scene ${number}`): DecisionRow {
  return {
    id: idOf(6_000 + number),
    question: 'scene_narrator',
    language: null,
    ...LINES,
    scene: { id: idOf(100 + number), key: `scene_${number}`, title },
  };
}

/** The facts of the project: its first two characters. */
export function castOf(targetLanguages: string[]): FactsAnswer {
  const characters = [1, 2].map((number) => ({
    ...cardOf(number),
    aliases: [],
    isSpeaker: true,
    description: null,
    manner: null,
    note: null,
    humanFields: [],
  }));
  return {
    project: { id: PROJECT_ID, name: 'First game', sourceLanguage: 'ja', targetLanguages },
    language: targetLanguages[0] ?? '',
    version: 5,
    characters,
    terms: [],
    addresses: [],
  };
}
