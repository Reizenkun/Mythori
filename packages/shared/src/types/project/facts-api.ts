import type { z } from 'zod';
import type {
  addressEdit,
  addressView,
  changeAnswer,
  changeDetails,
  changedRow,
  changeLine,
  changeLinesAnswer,
  changesAnswer,
  changeView,
  characterEdit,
  characterView,
  factEditAnswer,
  factsAnswer,
  narratorAnswer,
  narratorEdit,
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
export type NarratorEdit = z.infer<typeof narratorEdit>;
export type NarratorAnswer = z.infer<typeof narratorAnswer>;
export type FactEditAnswer = z.infer<typeof factEditAnswer>;
export type ChangedRow = z.infer<typeof changedRow>;
export type ChangeView = z.infer<typeof changeView>;
export type ChangeDetails = z.infer<typeof changeDetails>;
export type ChangesAnswer = z.infer<typeof changesAnswer>;
export type ChangeAnswer = z.infer<typeof changeAnswer>;
export type ChangeLine = z.infer<typeof changeLine>;
export type ChangeLinesAnswer = z.infer<typeof changeLinesAnswer>;
