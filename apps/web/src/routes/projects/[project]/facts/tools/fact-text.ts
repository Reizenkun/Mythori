import type { Gender, TermKind } from '@mythori/shared/types/project/facts.ts';
import type { AddressView } from '@mythori/shared/types/project/facts-api.ts';
import { t } from 'yapyak';
import type { FormNote } from '../types/facts.ts';

type LineKind = Extract<AddressView['voice'], { lineKind: unknown }>['lineKind'];

/** A character's gender, one the game keeps to itself among them. */
export function genderText(gender: Gender): string {
  switch (gender) {
    case 'male':
      return t('Male');
    case 'female':
      return t('Female');
    case 'other':
      return t('Other');
    case 'not_shown':
      return t('The game does not show it');
    default:
      return gender satisfies never;
  }
}

/** What a term names. */
export function termKindText(kind: TermKind): string {
  switch (kind) {
    case 'person':
      return t('Person');
    case 'place':
      return t('Place');
    case 'item':
      return t('Item');
    case 'ability':
      return t('Ability');
    case 'organization':
      return t('Organization');
    case 'other':
      return t('Something else');
    default:
      return kind satisfies never;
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

/** Why the edit in a form was not saved. A form tells of a refused field beside the field. */
export function formNoteText(note: Exclude<FormNote, { kind: 'unchanged' | 'refused' }>): string {
  switch (note.kind) {
    case 'unsaved':
      return t('This form has changes. Save or cancel them first.');
    case 'gone':
      return t('This fact is no longer in the project');
    case 'busy':
      return t('Another change of the facts is being written. Try again.');
    case 'trouble':
      return note.trouble.status === 'refused'
        ? t('The change was not saved')
        : t('The change may not have been saved');
    default:
      return note satisfies never;
  }
}

/** The id of a fact's row: a link to the fact leads there. */
export function factRowId(id: string): string {
  return `fact-${id}`;
}
