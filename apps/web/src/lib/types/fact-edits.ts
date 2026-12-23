import type {
  Bearer,
  FactKind,
  NarratorPerson,
  TermForms,
} from '@mythori/shared/types/project/facts.ts';
import type { NarratorEdit } from '@mythori/shared/types/project/facts-api.ts';
import type { Trouble } from './trouble.ts';

/** The facts the pages list and edit: who narrates a scene is not among them. */
export type ListedKind = Exclude<FactKind, 'narrator'>;

/** A value of a fact by the name of its field; null for an empty one. */
type FieldValues = Readonly<
  Record<string, string | boolean | null | readonly Bearer[] | TermForms>
>;

/** A human's edit of one fact, as the backend takes it: only the fields he changed. */
export interface FactEdit {
  language: string;
  set: FieldValues;
}

/**
 * Who narrates a scene, as an edit tells it. Both fields: the backend holds one that is left out
 * against its stored value, and refuses a third person beside the character of a first one.
 */
export type NarratorSet = Required<NarratorEdit['set']>;

/** Who narrates a scene, as the user has chosen it so far. */
export interface NarratorChoice {
  /** Empty while nothing is said. */
  person: NarratorPerson | '';
  /**
   * Who says «I», for the first person: the id of a character's card, or NO_CHARACTER for none of
   * them. Empty while nobody is chosen.
   */
  teller: string;
}

/**
 * What a form says of an edit that was not saved. Unchanged: the user changed no field. Unsaved: he
 * opened another fact, and this form holds changes of his. Refused: the program does not keep the
 * values of these fields. Gone: the project has no such fact any more. No facts: the project has
 * none at all, and this one cannot be the first. Busy: another write held the facts. Trouble: any
 * other refusal, or a call that failed, after which the edit may be saved or not.
 */
export type FormNote =
  | { kind: 'unchanged' }
  | { kind: 'unsaved' | 'gone' | 'no_facts' | 'busy' }
  | { kind: 'refused'; fields: string[] }
  | { kind: 'trouble'; trouble: Trouble };
