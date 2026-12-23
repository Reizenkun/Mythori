import type { LineKind } from '@mythori/shared/schemas/project/normalized.ts';
import type { Gender, TermKind } from '@mythori/shared/types/project/facts.ts';

/**
 * A character's card to make, with what one language says of the character. In every new fact
 * `humanFields` names the fields a human set or had set by his word: the empty ones he chose too.
 */
export interface NewCharacter {
  id: string;
  /** As the original writes it. */
  sourceName: string;
  aliases: string[];
  gender: Gender | null;
  description: string | null;
  name: string | null;
  manner: string | null;
  note: string | null;
  humanFields: ('gender' | 'description' | 'name' | 'manner' | 'note')[];
}

export interface NewTerm {
  id: string;
  /** As the original writes it. */
  source: string;
  termKind: TermKind | null;
  target: string | null;
  /** The translations of the term that must not be used. */
  forbidden: string[];
  note: string | null;
  humanFields: ('termKind' | 'target' | 'forbidden' | 'note')[];
}

/** How a voice addresses the one it speaks to: a character's, or that of lines nobody speaks. */
export interface NewAddress {
  id: string;
  /** The speaker is a card, of the same call or made before it. */
  voice: { speakerId: string } | { lineKind: LineKind };
  form: string;
  quote: string | null;
  humanFields: 'form'[];
}

/** Facts to make in one project. What they say of a translation is all of one language. */
export interface NewFacts {
  projectId: string;
  language: string;
  characters: NewCharacter[];
  terms: NewTerm[];
  addresses: NewAddress[];
}

/** What is wrong with the facts, and where: no text of a fact is in either. */
export interface FactIssue {
  /** As `characters.12.name`. */
  path: string;
  message: string;
}

/**
 * What became of the facts to make. `created` gives the version the project's facts have since.
 * Nothing is written with a refusal. `exists`: an id, a name of a card or a voice stands twice in
 * the facts, or is there already.
 */
export type FactsCreated =
  | { kind: 'created'; version: number }
  | {
      kind: 'refused';
      reason: 'project_not_found' | 'language_not_in_project' | 'value_refused' | 'exists';
      issues: FactIssue[];
    };

// In every view the fields of the language are empty when the language says nothing of the fact.

export interface CharacterView {
  id: string;
  sourceName: string;
  aliases: string[];
  /** Whether the card's name is one the project's files give a speaker. */
  isSpeaker: boolean;
  gender: Gender | null;
  description: string | null;
  name: string | null;
  manner: string | null;
  note: string | null;
  humanFields: string[];
}

export interface TermView {
  id: string;
  source: string;
  termKind: TermKind | null;
  target: string | null;
  note: string | null;
  humanFields: string[];
}

export interface AddressView {
  id: string;
  voice: { speakerId: string; sourceName: string } | { lineKind: LineKind };
  /** Empty too when a human said that the voice keeps no fixed form: `humanFields` names it then. */
  form: string | null;
  humanFields: string[];
}

/** A project's facts as one language of its translation has them. */
export interface FactsView {
  /** Raised by one with every change; 0 while the project has never had a fact. */
  version: number;
  characters: CharacterView[];
  terms: TermView[];
  addresses: AddressView[];
}

/** A human's change of one fact of the project. */
export interface FactChange {
  projectId: string;
  /** The language of what the change says of a translation. */
  language: string;
  reason: string;
  /** `on_human_word`: the program makes the change, because the human asked for it. */
  source: { changedBy: 'human' | 'on_human_word'; authorId: string };
  write: FactWrite;
}

/**
 * The fact, and what its fields are to hold: null empties one, and one left out stays as it is. A
 * card's gender and description are the same for every language. An emptied form of address says
 * that the voice keeps no fixed one.
 */
export type FactWrite =
  | {
      fact: 'character';
      id: string;
      set: {
        gender?: Gender | null;
        description?: string | null;
        name?: string | null;
        manner?: string | null;
        note?: string | null;
      };
    }
  | { fact: 'term'; id: string; set: { target?: string | null; note?: string | null } }
  | { fact: 'address'; id: string; set: { form?: string | null } };

/**
 * What was changed in one row of a fact: only the fields that hold another value since, or that
 * became the human's with the value they held.
 */
export interface AppliedChange {
  changeId: string;
  factId: string;
  fact: FactWrite['fact'];
  /** Null for what the original says of the fact. */
  language: string | null;
  /** Null when the language said nothing of the fact yet. */
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  /** The fields of the row a human had set before this change; none when the row was not there. */
  humanBefore: readonly string[];
}

/**
 * What became of a change. `changed` gives the version the project's facts have since, a change
 * for each row, the original's first, how many different lines they touch, whatever the number of
 * languages, and how many open questions about the facts they answered. `unchanged`: every field
 * sent holds the value and is the human's already, so nothing is written. `not_found`: the project
 * has no such fact of the kind. Nothing is written with a refusal.
 */
export type FactChanged =
  | { kind: 'changed'; version: number; changes: AppliedChange[]; lines: number; settled: number }
  | { kind: 'unchanged' }
  | {
      kind: 'refused';
      reason: 'project_not_found' | 'not_found' | 'language_not_in_project' | 'value_refused';
    };
