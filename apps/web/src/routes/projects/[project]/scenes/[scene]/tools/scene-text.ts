import type { NarratorAnswer } from '@mythori/shared/types/project/facts-api.ts';
import type { LineIssue, TranslationView } from '@mythori/shared/types/project/projects-api.ts';
import { t } from 'yapyak';
import type { DraftNote } from '../types/drafts.ts';

/** Who narrates the scene. */
export function narratorText(narrator: NarratorAnswer['narrator']): string {
  if (narrator === null || narrator.person === null) {
    return t('Narrator: not said yet');
  }
  const { person, character, humanFields } = narrator;
  switch (person) {
    case 'first':
      if (character !== null) {
        return t('Narrator: first person, told by {name}', { name: character.sourceName });
      }
      return humanFields.includes('characterId')
        ? t('Narrator: first person, not one of the characters')
        : t('Narrator: first person, nobody has said who');
    case 'second':
      return t('Narrator: second person');
    case 'third':
      return t('Narrator: third person');
    default:
      return person satisfies never;
  }
}

/** Who changed a line's translation last. */
export function changedByText(changedBy: TranslationView['lastChangedBy']): string {
  switch (changedBy) {
    case 'model':
      return t('Changed by a model');
    case 'human':
      return t('Changed by a human');
    case 'on_human_word':
      return t("Changed on a human's word");
    default:
      return changedBy satisfies never;
  }
}

/** Why the text of a line was not saved. */
export function draftNoteText(note: DraftNote): string {
  switch (note.kind) {
    case 'empty':
      return t('The text is empty');
    case 'changed':
      return note.isShown
        ? t(
            'The line changed while you were editing. Its new text is shown above. Save again to replace it.',
          )
        : t('The line changed while you were editing. Read the lines again.');
    case 'original_changed':
      return note.isShown
        ? t(
            'The original of this line changed. The new one is shown above. Save again if your text still fits it.',
          )
        : t('The original of this line changed. Read the lines again.');
    case 'closed':
      return t('This line is closed and takes no translation');
    case 'busy':
      return t('Another change of this line is being written. Try again.');
    case 'refused_by_checks':
      return t('The checks did not take this text');
    case 'trouble':
      return note.trouble.status === 'refused'
        ? t('The text was not saved')
        : t('The text may not have been saved');
    default:
      return note satisfies never;
  }
}

/** What a check found in the text of a line. */
export function lineIssueText({ code, found }: LineIssue): string {
  switch (code) {
    case 'line.source_left':
      return t('It holds a letter of the original: {found}', { found });
    case 'line.request_mark':
      return t('It opens with a mark of the request: {found}', { found });
    default:
      return code satisfies never;
  }
}

/** The id of a line's row, by the number the page shows: the focus goes there. */
export function lineRowId(number: number): string {
  return `line-${number}`;
}
