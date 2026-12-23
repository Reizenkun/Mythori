import { gender } from '@mythori/shared/schemas/project/facts.ts';
import type { Gender } from '@mythori/shared/types/project/facts.ts';
import type { AddressView } from '@mythori/shared/types/project/facts-api.ts';
import { t } from 'yapyak';

type LineKind = Extract<AddressView['voice'], { lineKind: unknown }>['lineKind'];

/** A character's gender, one the game keeps to itself among them. */
export function genderText(value: Gender): string {
  switch (value) {
    case 'male':
      return t('Male');
    case 'female':
      return t('Female');
    case 'other':
      return t('Other');
    case 'not_shown':
      return t('The game does not show it');
    default:
      return value satisfies never;
  }
}

/** The lines nobody speaks, by their kind: what stands where a form of address names its speaker. */
export function voiceText(kind: LineKind): string {
  switch (kind) {
    case 'dialogue':
      return t('Dialogue without a speaker');
    case 'narration':
      return t('Narration');
    case 'choice':
      return t('Choices');
    case 'name':
      return t('Names');
    case 'system':
      return t('System text');
    default:
      return kind satisfies never;
  }
}

/** The name of a fact's field, by the word the program has for it. */
export function fieldText(field: string): string {
  switch (field) {
    case 'name':
      return t('Name');
    case 'gender':
      return t('Gender');
    case 'manner':
      return t('Manner of speech');
    case 'note':
      return t('Note to the translator');
    case 'description':
      return t('Description');
    case 'target':
      return t('Translation');
    case 'form':
      return t('Form of address');
    case 'isRole':
      return t('A role, not one person');
    default:
      return field;
  }
}

/** What a field of a fact held or holds. */
export function valueText(field: string, value: unknown): string {
  if (value === null) {
    return t('Empty');
  }
  if (field === 'isRole') {
    return value === true ? t('Yes') : t('No');
  }
  const known = gender.safeParse(value);
  return field === 'gender' && known.success ? genderText(known.data) : String(value);
}

/** How many lines say or name the changed fact. */
export function touchedText(lines: number): string {
  return t('{lines, plural, one {# line says or names it} other {# lines say or name it}}', {
    lines,
  });
}

/** How many of these lines have a translation from before the change. */
export function waitingText(count: number): string {
  return t('Still translated by the earlier facts: {count}', { count });
}

/** The id of a fact's row: a link to the fact leads there. */
export function factRowId(id: string): string {
  return `fact-${id}`;
}
