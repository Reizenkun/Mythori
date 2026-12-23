import type { z } from 'zod';
import type {
  addressView,
  characterView,
  factsAnswer,
  termView,
} from '../../contract/facts-api.ts';

export type CharacterView = z.infer<typeof characterView>;
export type TermView = z.infer<typeof termView>;
export type AddressView = z.infer<typeof addressView>;
export type FactsAnswer = z.infer<typeof factsAnswer>;
