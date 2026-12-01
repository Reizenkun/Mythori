import { z } from 'zod';

// What a model that takes no schema in the request is told of the answer's
// shape, in the system prompt. The library writes the whole converted schema
// there; this is the same schema without what tells a model nothing: the
// draft it follows, the ban on other keys in every object, and the largest
// integer a number may be. Measured on the three answers of a run
// (2026-11-11): 770 characters become 604 for a translation, 1,759 become
// 1,564 for a check, 4,625 become 4,175 for an analysis; with the shape a
// request shows instead of the one its answer is read by (`shown`), 331 and
// 1,320. Everything a schema says of a field stays: type, description,
// limits, which fields are required.

const PREFIX = 'JSON schema:';
const SUFFIX = 'You MUST answer with a JSON object that matches the JSON schema above.';

/** A key of a converted schema that only repeats what the conversion always writes. */
function isBookkeeping(key: string, value: unknown): boolean {
  if (key === '$schema') return true;
  if (key === 'additionalProperties') return value === false;
  if (key === 'maximum') return value === Number.MAX_SAFE_INTEGER;
  if (key === 'minimum') return value === Number.MIN_SAFE_INTEGER;
  return false;
}

function pruned(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(pruned);
  if (node === null || typeof node !== 'object') return node;
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (isBookkeeping(key, value)) continue;
    // Under `properties` the keys are the answer's own field names: all of them stay.
    kept[key] =
      key === 'properties'
        ? Object.fromEntries(
            Object.entries(value as object).map(([name, field]) => [name, pruned(field)]),
          )
        : pruned(value);
  }
  return kept;
}

/** The words that show `schema` to a model, in the form the library's own take (structured-call.ts). */
export function shapeInstruction(schema: z.ZodType): string {
  return `${PREFIX}\n${JSON.stringify(pruned(z.toJSONSchema(schema, { target: 'draft-7' })))}\n${SUFFIX}`;
}
