import { z } from 'zod';

/** How much a model thinks before it answers (`reasoning_effort`). */
export const reasoningEffort = z.enum(['none', 'minimal', 'low', 'medium', 'high']);
export type ReasoningEffort = z.infer<typeof reasoningEffort>;
