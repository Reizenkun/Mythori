import type { z } from 'zod';
import type { decisionQuestion, decisionState } from '../../schemas/project/decisions.ts';

export type DecisionQuestion = z.infer<typeof decisionQuestion>;
export type DecisionState = z.infer<typeof decisionState>;
