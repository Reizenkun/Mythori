import type { DecisionQuestion } from '@mythori/shared/types/project/decisions.ts';
import type { FormGender, Gender, TermKind } from '@mythori/shared/types/project/facts.ts';
import type { NarratorView } from './facts.ts';
import type { TouchLine } from './touched.ts';

/** What a question is asked about. */
export type Subject = { factId: string } | { sceneId: string } | { speakerId: string };

/**
 * A question the facts leave open: one that `standing` asks, and no other. An open decision of
 * another question would be settled as answered by the next change of any fact, so no code may
 * write one: a question joins these together with the code that asks it. The one about a word that
 * several terms share needs a key for its decision first.
 */
export interface Standing {
  question: Extract<
    DecisionQuestion,
    | 'speaker_card'
    | 'character_gender'
    | 'term_bearer'
    | 'scene_narrator'
    | 'character_name'
    | 'term_form'
  >;
  subject: Subject;
  /** Null for a question about the original, which is one for every language. */
  language: string | null;
}

/** What tells the question of a decision from every other of its project. */
export interface DecisionKey {
  question: DecisionQuestion;
  subjectId: string;
  language: string | null;
}

/** A question a check found, with the lines it is about. */
export interface Found extends Standing {
  lineIds: string[];
}

/**
 * What the questions are decided by: the project's facts in all its languages, and the scenes and
 * speakers of its files. A language that says nothing of a fact is not among the fact's own.
 */
export interface CheckFacts {
  languages: string[];
  /** In the project's order. */
  scenes: string[];
  speakers: { id: string; designation: string }[];
  characters: {
    id: string;
    sourceName: string;
    aliases: string[];
    gender: Gender | null;
    /** Different people stand behind the card: it has no gender, and none is asked. */
    isRole: boolean;
    names: Record<string, string | null>;
  }[];
  terms: {
    id: string;
    source: string;
    termKind: TermKind | null;
    /** Both scenes are null for a bearer of the whole game. */
    bearers: { characterId: string; firstSceneId: string | null; lastSceneId: string | null }[];
    targets: Record<string, string | null>;
    forms: Record<string, Partial<Record<FormGender, string>>>;
  }[];
  /** A scene of which nobody has said anything is not among them. */
  narrators: (NarratorView & { sceneId: string })[];
}

/** What a check goes by: the version of the facts, the facts and the lines, all of one moment. */
export interface CheckRead {
  version: number;
  facts: CheckFacts;
  lines: TouchLine[];
}

/**
 * What became of a check. `checked` gives how many decisions it opened and settled, and how many
 * are open since. `no_facts`: the project has never had a fact, and everything would be asked.
 * `facts_changed`: the facts or the languages are others than those the check went by. Nothing is
 * written with a refusal.
 */
export type FactsChecked =
  | { kind: 'checked'; opened: number; settled: number; open: number }
  | { kind: 'refused'; reason: 'project_not_found' | 'no_facts' | 'facts_changed' };
