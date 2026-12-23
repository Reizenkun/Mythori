import type { z } from 'zod';
import type {
  checkMarkKind,
  checkOutput,
  itemsOutput,
  verifyOutput,
} from '../../schemas/project/translation-check.ts';

export type CheckMarkKind = z.infer<typeof checkMarkKind>;
export type CheckOutput = z.infer<typeof checkOutput>;
export type ItemsOutput = z.infer<typeof itemsOutput>;
export type VerifyOutput = z.infer<typeof verifyOutput>;
