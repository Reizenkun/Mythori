import type { SceneHead, TranslationView } from '@mythori/shared/types/project/projects-api.ts';
import { t } from 'yapyak';

/** The scene's name: its key when it has no title, or a blank one. */
export function sceneName({ title, key }: SceneHead): string {
  return title === null || title.trim() === '' ? key : title;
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

/** The id of a line's row, by the number the page shows: the focus goes there. */
export function lineRowId(number: number): string {
  return `line-${number}`;
}
