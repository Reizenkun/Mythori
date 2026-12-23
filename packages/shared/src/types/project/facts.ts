import type { z } from 'zod';
import type { factKind, gender, termKind } from '../../schemas/project/facts.ts';

export type FactKind = z.infer<typeof factKind>;
export type Gender = z.infer<typeof gender>;
export type TermKind = z.infer<typeof termKind>;
