import { FACT_NOT_FOUND, FACTS_BUSY, FACTS_NONE } from '@mythori/shared/contract/facts-api.ts';
import { t } from 'yapyak';
import type { FormNote } from '../../types/fact-edits.ts';
import type { Trouble } from '../../types/trouble.ts';

// Where the backend's refusal of an edit names one of its fields, and where it names them all.
const FIELD_PATH = 'set.';
const EDIT_PATH = 'set';

// A place inside the list of a term's bearers is told as the list: the form has one place for it.
function fieldAt(path: string, whole: string | undefined): string[] {
  if (path === EDIT_PATH) {
    return whole === undefined ? [] : [whole];
  }
  if (!path.startsWith(FIELD_PATH)) {
    return [];
  }
  const field = path.slice(FIELD_PATH.length);
  return [field.startsWith('bearers.') ? 'bearers' : field];
}

/**
 * What the form of an edit says when the edit ended so. The backend refuses an edit as a whole for
 * what it alone knows, such as a character who is gone: `whole` is the field that is about then.
 */
export function formNoteOf(trouble: Trouble, whole?: string): FormNote {
  if (trouble.status === 'refused') {
    const { refusal } = trouble;
    if (refusal.code === FACT_NOT_FOUND) {
      return { kind: 'gone' };
    }
    if (refusal.code === FACTS_NONE) {
      return { kind: 'no_facts' };
    }
    if (refusal.code === FACTS_BUSY) {
      return { kind: 'busy' };
    }
    const fields = new Set((refusal.issues ?? []).flatMap(({ path }) => fieldAt(path, whole)));
    if (fields.size > 0) {
      return { kind: 'refused', fields: [...fields] };
    }
  }
  return { kind: 'trouble', trouble };
}

/** Why the program does not keep what the user gave the field. */
export function refusedFieldText(field: string): string {
  switch (field) {
    case 'bearers':
      return t(
        'One of these characters is no longer in the project, or there are too many of them',
      );
    case 'characterId':
      return t('This character is no longer in the project');
    default:
      return t('This text is too long or holds a character Mythori cannot keep');
  }
}

/** Why an edit was not saved. A form tells of a refused field beside the field, not by this. */
export function formNoteText(note: Exclude<FormNote, { kind: 'unchanged' }>): string {
  switch (note.kind) {
    case 'unsaved':
      return t('This form has changes. Save or cancel them first.');
    case 'gone':
      return t('This fact is no longer in the project');
    case 'no_facts':
      return t('This project has no facts yet');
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
