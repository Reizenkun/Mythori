import type { z } from 'zod';
import type { castOutput } from '../../schemas/project/cast.ts';

export type CastOutput = z.infer<typeof castOutput>;
