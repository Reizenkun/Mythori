import type { z } from 'zod';
import type { factsBundle } from '../../contract/facts-bundle.ts';

export type FactsBundle = z.infer<typeof factsBundle>;
