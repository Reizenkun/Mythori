import type { z } from 'zod';
import type { roleHoldView, runAction, runSnapshot, runStateAnswer } from '../contract/run-api.ts';
import type { runReport, runState } from '../schemas/runs.ts';

export type RunState = z.infer<typeof runState>;

export type RunReport = z.infer<typeof runReport>;

export type RunAction = z.infer<typeof runAction>;

export type RunStateAnswer = z.infer<typeof runStateAnswer>;

export type RoleHoldView = z.infer<typeof roleHoldView>;

export type RunSnapshot = z.infer<typeof runSnapshot>;
