import type { TermKind } from '@mythori/shared/types/project/facts.ts';
import { t } from 'yapyak';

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
