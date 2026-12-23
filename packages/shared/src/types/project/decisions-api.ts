import type { z } from 'zod';
import type {
  checkAnswer,
  decisionRow,
  decisionsAnswer,
  rowsAnswer,
} from '../../contract/decisions-api.ts';

export type CheckAnswer = z.infer<typeof checkAnswer>;
export type DecisionsAnswer = z.infer<typeof decisionsAnswer>;
export type DecisionRow = z.infer<typeof decisionRow>;
export type RowsAnswer = z.infer<typeof rowsAnswer>;
