import {
  bearer,
  FACT_LIST_LIMIT,
  factName,
  factText,
  gender,
  narratorPerson,
  termForms,
  termKind,
} from '@mythori/shared/schemas/project/facts.ts';
import { languageTag } from '@mythori/shared/schemas/project/languages.ts';
import { changedBy } from '@mythori/shared/schemas/project/projects.ts';
import { z } from 'zod';
import type { FactChange } from '../types/facts.ts';
import { isBearerTwice } from './bearers.ts';

// In small letters, as the database gives an id back: the change tells the fact by it.
const rowId = z.guid().toLowerCase();

const bearers = z
  .array(bearer)
  .max(FACT_LIST_LIMIT)
  .refine((given) => !isBearerTwice(given), { error: 'A term is said of each of them once.' });

// Strict: a field under a wrong name is refused, or the human would be told that nothing changed.
const factChange = z.strictObject({
  projectId: z.guid(),
  language: languageTag,
  reason: factText,
  source: z.strictObject({ changedBy: changedBy.exclude(['model']), authorId: z.guid() }),
  write: z.discriminatedUnion('fact', [
    z.strictObject({
      fact: z.literal('character'),
      id: rowId,
      set: z.strictObject({
        isRole: z.boolean().optional(),
        gender: gender.nullable().optional(),
        description: factText.nullable().optional(),
        name: factName.nullable().optional(),
        manner: factText.nullable().optional(),
        note: factText.nullable().optional(),
      }),
    }),
    z.strictObject({
      fact: z.literal('term'),
      id: rowId,
      set: z.strictObject({
        termKind: termKind.nullable().optional(),
        bearers: bearers.optional(),
        target: factText.nullable().optional(),
        forms: termForms.optional(),
        note: factText.nullable().optional(),
      }),
    }),
    z.strictObject({
      fact: z.literal('address'),
      id: rowId,
      set: z.strictObject({ form: factText.nullable().optional() }),
    }),
    z.strictObject({
      fact: z.literal('narrator'),
      sceneId: rowId,
      set: z.strictObject({
        person: narratorPerson.nullable().optional(),
        characterId: rowId.nullable().optional(),
      }),
    }),
  ]),
}) satisfies z.ZodType<FactChange>;

/** A copy of the change; null when a value of it is none the program keeps. */
export function checkedChange(given: FactChange): FactChange | null {
  return factChange.safeParse(given).data ?? null;
}
