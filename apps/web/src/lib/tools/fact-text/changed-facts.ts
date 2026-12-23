import type { ChangedRow } from '@mythori/shared/types/project/facts-api.ts';
import type { ChangedFact, ChangedField } from '../../types/facts.ts';

/** The fields that are texts of the translation; the others are notes about the fact. */
const TRANSLATED_FIELDS = ['name', 'target', 'form'];

function fieldsOf({ language, before, after }: ChangedRow): ChangedField[] {
  return Object.entries(after).map(([name, value]) => ({
    name,
    before: before?.[name] ?? null,
    after: value,
    language: TRANSLATED_FIELDS.includes(name) ? (language ?? undefined) : undefined,
  }));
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
    fields: ofFact.flatMap(fieldsOf),
  }));
}
