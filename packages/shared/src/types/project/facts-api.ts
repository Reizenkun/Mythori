import type { z } from 'zod';
import type {
  addressEdit,
  addressView,
  characterEdit,
  characterView,
  factEditAnswer,
  factsAnswer,
  termEdit,
  termView,
} from '../../contract/facts-api.ts';

export type CharacterView = z.infer<typeof characterView>;
export type TermView = z.infer<typeof termView>;
export type AddressView = z.infer<typeof addressView>;
export type FactsAnswer = z.infer<typeof factsAnswer>;
export type CharacterEdit = z.infer<typeof characterEdit>;
export type TermEdit = z.infer<typeof termEdit>;
export type AddressEdit = z.infer<typeof addressEdit>;
export type FactEditAnswer = z.infer<typeof factEditAnswer>;
