import type { z } from 'zod';
import type { linesBundle } from '../contract/project-bundle.ts';

export type LinesBundle = z.infer<typeof linesBundle>;
