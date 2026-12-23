import type { z } from 'zod';
import type {
  bearer,
  factKind,
  formGender,
  gender,
  narratorPerson,
  termForms,
  termKind,
} from '../../schemas/project/facts.ts';

export type FactKind = z.infer<typeof factKind>;
export type Gender = z.infer<typeof gender>;
export type FormGender = z.infer<typeof formGender>;
export type TermKind = z.infer<typeof termKind>;
export type NarratorPerson = z.infer<typeof narratorPerson>;
export type TermForms = z.infer<typeof termForms>;
export type Bearer = z.infer<typeof bearer>;
