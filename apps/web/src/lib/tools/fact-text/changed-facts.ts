import type { ChangedRow } from '@mythori/shared/types/project/facts-api.ts';
import type { ChangedFact, ChangedField } from '../../types/facts.ts';

/** The fields that are texts of the translation; the others are notes about the fact. */
const TRANSLATED_FIELDS = ['name', 'target', 'form', 'forms.male', 'forms.female', 'forms.other'];

// Only the first person says «I»: in a scene told otherwise an empty one tells nothing.
function saysNothing({ name, before, after }: ChangedField, { after: set }: ChangedRow): boolean {
  const isFirst = set.person === undefined || set.person === 'first';
  return name === 'characterId' && before === null && after === null && !isFirst;
}

function fieldsOf(row: ChangedRow): ChangedField[] {
  const { language, before, after } = row;
  return Object.entries(after)
    .map(([name, value]) => ({
      name,
      before: before?.[name] ?? null,
      after: value,
      language: TRANSLATED_FIELDS.includes(name) ? (language ?? undefined) : undefined,
    }))
    .filter((field) => !saysNothing(field, row));
}

/**
 * The facts of a change's rows, in their order. What the original says of a fact and what a
 * language says of it are two rows, and one fact.
 */
export function changedFacts(rows: readonly ChangedRow[]): ChangedFact[] {
  const byFact = Map.groupBy(rows, ({ factId }) => factId);
  return [...byFact].map(([factId, ofFact]) => ({
    factId,
    label: ofFact[0]?.label ?? '',
    sceneId: ofFact[0]?.sceneId ?? null,
    fields: ofFact.flatMap(fieldsOf),
  }));
}
