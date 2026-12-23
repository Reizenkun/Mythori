import type { z } from 'zod';
import type {
  changedBy,
  placeOrigin,
  placeRules,
  projectKind,
  rulesByPlace,
  speakerState,
  utteranceOrigin,
} from '../schemas/project/projects.ts';

export type ProjectKind = z.infer<typeof projectKind>;
export type SpeakerState = z.infer<typeof speakerState>;
export type ChangedBy = z.infer<typeof changedBy>;
export type UtteranceOrigin = z.infer<typeof utteranceOrigin>;
export type PlaceOrigin = z.infer<typeof placeOrigin>;
export type PlaceRules = z.infer<typeof placeRules>;
export type RulesByPlace = z.infer<typeof rulesByPlace>;
