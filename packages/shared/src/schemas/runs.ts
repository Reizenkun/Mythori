import { z } from 'zod';

export const runState = z.enum(['running', 'paused', 'stopping', 'ended']);
