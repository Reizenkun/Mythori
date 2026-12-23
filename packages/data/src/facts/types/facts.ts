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
