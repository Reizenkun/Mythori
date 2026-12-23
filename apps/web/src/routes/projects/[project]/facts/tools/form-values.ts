import type { FactEdit } from '../../../../../lib/types/fact-edits.ts';
import type { FactForm, FieldValue } from '../types/facts.ts';

function heldBy(value: FieldValue | undefined): FieldValue | null {
  const isEmpty = value === undefined || (typeof value === 'string' && value.trim() === '');
  return isEmpty ? null : value;
}

/**
 * Only what the user changed: a field he left alone may hold another value by now, and the form
 * would write the old one back.
 */
export function changedIn({
  opened,
  values,
}: Pick<FactForm, 'opened' | 'values'>): FactEdit['set'] {
  // The backend keeps no gender of a role and empties none by itself.
  const left = values.isRole === true ? { ...values, gender: '' } : values;
  const changed = Object.entries(left).filter(
    ([field, value]) => heldBy(value) !== heldBy(opened[field]),
  );
  return Object.fromEntries(changed.map(([field, value]) => [field, heldBy(value)]));
}
