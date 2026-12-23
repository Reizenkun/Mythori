import type { z } from 'zod';
import type {
  factKind,
  formGender,
  gender,
  narratorPerson,
  termKind,
} from '../../schemas/project/facts.ts';

export type FactKind = z.infer<typeof factKind>;
export type Gender = z.infer<typeof gender>;
export type FormGender = z.infer<typeof formGender>;
export type TermKind = z.infer<typeof termKind>;
export type NarratorPerson = z.infer<typeof narratorPerson>;
