import type { z } from 'zod';
import type { runReport, runState } from '../schemas/runs.ts';

export type RunState = z.infer<typeof runState>;

export type RunReport = z.infer<typeof runReport>;
