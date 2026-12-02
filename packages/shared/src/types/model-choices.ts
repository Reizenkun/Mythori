import type { z } from 'zod';
import type { modelField } from '../schemas/model-choices.ts';

export type ModelField = z.infer<typeof modelField>;
