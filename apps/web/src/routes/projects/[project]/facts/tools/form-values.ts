import type { Bearer } from '@mythori/shared/types/project/facts.ts';
import type { TermView } from '@mythori/shared/types/project/facts-api.ts';
import type { FactEdit } from '../../../../../lib/types/fact-edits.ts';
import type { Changes, FactForm, FieldValue } from '../types/facts.ts';

// The forms of a title are one field of an edit, and one field each everywhere else.
const FORMS = 'forms.';

/**
 * Whether the form shows the field while it holds these values: a role has no gender to choose, and
 * only a word for a person is said of somebody.
 */
export function isOffered(field: string, values: FactForm['values']): boolean {
  if (field === 'gender') {
    return values.isRole !== true;
  }
  return (field !== 'bearers' && !field.startsWith(FORMS)) || values.termKind === 'person';
}

/** Whom the term is said of, as an edit names them. */
export function bearersIn({ bearers }: TermView): Bearer[] {
  return bearers.map(({ characterId, firstSceneId, lastSceneId }) =>
    firstSceneId === null || lastSceneId === null
      ? { characterId }
      : { characterId, firstSceneId, lastSceneId },
  );
}

/** The one text of a bearer: a character in two parts of the game is two bearers. */
export function bearerKey({ characterId, firstSceneId, lastSceneId }: Bearer): string {
  return [characterId, firstSceneId, lastSceneId].join(' ');
}

function heldBy(value: FieldValue | undefined): FieldValue | null {
  const isEmpty = value === undefined || (typeof value === 'string' && value.trim() === '');
  return isEmpty ? null : value;
}

// Two lists of bearers in another order say the same.
function comparable(value: FieldValue | undefined): string | boolean | null {
  const held = heldBy(value);
  return typeof held === 'object' && held !== null ? held.map(bearerKey).sort().join() : held;
}

/**
 * Only what the user changed: a field he left alone may hold another value by now, and the form
 * would write the old one back. What the form no longer shows stays as it was too, but for the
 * gender of a card that became a role: the backend keeps none, and empties none by itself.
 */
export function changedIn({ opened, values }: Pick<FactForm, 'opened' | 'values'>): Changes {
  const left = values.isRole === true ? { ...values, gender: '' } : values;
  const changed = Object.entries(left).filter(
    ([field, value]) =>
      (field === 'gender' || isOffered(field, values)) &&
      comparable(value) !== comparable(opened[field]),
  );
  return Object.fromEntries(changed.map(([field, value]) => [field, heldBy(value)]));
}

/** The changes as the backend takes them. */
export function editOf(changes: Changes): FactEdit['set'] {
  const entries = Object.entries(changes);
  const forms = entries
    .filter(([field]) => field.startsWith(FORMS))
    .map(([field, value]) => [field.slice(FORMS.length), value]);
  const others = Object.fromEntries(entries.filter(([field]) => !field.startsWith(FORMS)));
  return forms.length === 0 ? others : { ...others, forms: Object.fromEntries(forms) };
}
