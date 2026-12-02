import type { z } from 'zod';
import type { runState } from '../schemas/runs.ts';

export type RunState = z.infer<typeof runState>;
