import type { z } from 'zod';
import type { earlierChoice, locationAnswer, locationChoice } from '../contract/location.ts';

export type LocationChoice = z.infer<typeof locationChoice>;

export type EarlierChoice = z.infer<typeof earlierChoice>;

export type LocationAnswer = z.infer<typeof locationAnswer>;
