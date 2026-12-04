import type { z } from 'zod';
import type { locationAnswer, locationChoice } from '../contract/location.ts';

export type LocationChoice = z.infer<typeof locationChoice>;

export type LocationAnswer = z.infer<typeof locationAnswer>;
