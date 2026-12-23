import { FACT_NOT_FOUND, FACTS_BUSY } from '@mythori/shared/contract/facts-api.ts';
import { t } from 'yapyak';
import type { Refusal } from '../../types/api.ts';
import type { FormNote } from '../../types/fact-edits.ts';
import type { Trouble } from '../../types/trouble.ts';

// Where the backend's refusal of an edit names one of its fields.
const FIELD_PATH = 'set.';

function refusedFields({ issues = [] }: Refusal): string[] {
  const paths = issues.map(({ path }) => path).filter((path) => path.startsWith(FIELD_PATH));
  return paths.map((path) => path.slice(FIELD_PATH.length));
}

/** What the form of an edit says when the edit ended so. */
export function formNoteOf(trouble: Trouble): FormNote {
  if (trouble.status === 'refused') {
    const { refusal } = trouble;
    if (refusal.code === FACT_NOT_FOUND) {
      return { kind: 'gone' };
    }
    if (refusal.code === FACTS_BUSY) {
      return { kind: 'busy' };
    }
    const fields = refusedFields(refusal);
    if (fields.length > 0) {
      return { kind: 'refused', fields };
    }
  }
  return { kind: 'trouble', trouble };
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
