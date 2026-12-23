import type { z } from 'zod';
import type { checkAnswer } from '../../contract/decisions-api.ts';

export type CheckAnswer = z.infer<typeof checkAnswer>;
