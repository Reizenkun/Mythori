import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';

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
