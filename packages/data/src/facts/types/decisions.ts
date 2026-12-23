import type { DecisionQuestion } from '@mythori/shared/types/project/decisions.ts';
import type {
  FormGender,
  Gender,
  NarratorPerson,
  TermKind,
} from '@mythori/shared/types/project/facts.ts';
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
    /**
     * The marks of the term's own row: `bearers` among them says a human named who bears it, or
     * that nobody of the characters does.
     */
    humanFields: string[];
  }[];
  /** A scene of which nobody has said anything is not among them. */
  narrators: {
    sceneId: string;
    person: NarratorPerson | null;
    /** Null for one who is none of the characters: `humanFields` names the field then. */
    characterId: string | null;
    humanFields: string[];
  }[];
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

/** The open decisions of one question, and of one language when it is asked of one. */
export interface DecisionGroup {
  question: DecisionQuestion;
  /** Null for a question about the original. */
  language: string | null;
  open: number;
  /** The lines they are about: one that several of them share is counted once. */
  lines: number;
}

/** What a project's facts lack: what the last check of them found, less what was answered since. */
export interface DecisionGroups {
  factsVersion: number;
  /**
   * The version of the facts the last check read, and when. Both are null while no check has read
   * them in every language of the project.
   */
  checkedVersion: number | null;
  checkedAt: Date | null;
  groups: DecisionGroup[];
}

/** The open decisions of a group, from the place `from` up to `to`, which is not read itself. */
export interface DecisionWindow {
  projectId: string;
  question: DecisionQuestion;
  /** Null for a question about the original. */
  language: string | null;
  /** The language whose name of a character, or translation of a title, is read with a decision. */
  viewLanguage: string;
  from: number;
  to: number;
}

/** How far the lines of a decision are translated into one language. */
export interface LanguageLines {
  language: string;
  /** Those that have a translated text. */
  translated: number;
  /** Those a human changed last, or the program on his word. */
  byHuman: number;
}

/** A character who bears a title in any scene. */
export interface TitleBearer {
  characterId: string;
  sourceName: string;
  gender: Gender | null;
}

/**
 * An open decision, with what it is asked about: a character, a speaker who has no card, a term
 * that names a person, or a scene.
 */
export interface DecisionRow {
  id: string;
  question: DecisionQuestion;
  language: string | null;
  lines: number;
  /** Every language of the project for a question about the original; else the decision's own. */
  languages: LanguageLines[];
  character?: {
    id: string;
    sourceName: string;
    gender: Gender | null;
    isRole: boolean;
    /** The name in the language of the window. */
    name: string | null;
  };
  speaker?: { id: string; designation: string };
  term?: {
    id: string;
    source: string;
    /** The translation in the language of the window. */
    target: string | null;
    /** Each once, by their names, whatever the number of his stretches. */
    bearers: TitleBearer[];
    /** The genders of theirs that the translation has no form for. */
    missingForms: FormGender[];
  };
  scene?: { id: string; key: string; title: string | null };
}
