import type { ChangedRow } from '@mythori/shared/types/project/facts-api.ts';

/** The names of the characters in the original, by the ids of their cards. */
export type CardNames = ReadonlyMap<string, string>;

/** A field of a fact that was changed, whatever the program keeps in it. */
export interface ChangedField {
  name: string;
  /** Null for an empty one. */
  before: unknown;
  after: unknown;
  /** The language of both values, when they are texts of the translation. */
  language: string | undefined;
}

/** A fact with everything one change did to it. */
export interface ChangedFact extends Pick<ChangedRow, 'factId' | 'label' | 'sceneId'> {
  fields: ChangedField[];
}
