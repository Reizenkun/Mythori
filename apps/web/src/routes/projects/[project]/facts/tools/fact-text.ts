import type { TermKind } from '@mythori/shared/types/project/facts.ts';
import { t } from 'yapyak';
import type { FormNote } from '../types/facts.ts';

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

/** Why an edit was not saved. A form tells of a refused field beside the field, not by this. */
export function formNoteText(note: Exclude<FormNote, { kind: 'unchanged' }>): string {
  switch (note.kind) {
    case 'unsaved':
      return t('This form has changes. Save or cancel them first.');
    case 'gone':
      return t('This fact is no longer in the project');
    case 'busy':
      return t('Another change of the facts is being written. Try again.');
    case 'refused':
      return t('The change was not saved');
    case 'trouble':
      return note.trouble.status === 'refused'
        ? t('The change was not saved')
        : t('The change may not have been saved');
    default:
      return note satisfies never;
  }
}
