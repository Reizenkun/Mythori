import type { LineKind } from '@mythori/shared/schemas/project/normalized.ts';
import type {
  Bearer,
  FactKind,
  FormGender,
  Gender,
  NarratorPerson,
  TermForms,
  TermKind,
} from '@mythori/shared/types/project/facts.ts';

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
  /** Different people of one name stand behind the card, so it has no gender. */
  isRole: boolean;
  gender: Gender | null;
  description: string | null;
  name: string | null;
  manner: string | null;
  note: string | null;
  humanFields: string[];
}

/** A character a term is said of, as the project keeps it. */
export interface TermBearer {
  characterId: string;
  /** From this scene to the last, both included; both empty for the whole game. */
  firstSceneId: string | null;
  lastSceneId: string | null;
}

export interface TermView {
  id: string;
  source: string;
  termKind: TermKind | null;
  /** By the names of their cards, and a card's stretches in the order of the scenes. */
  bearers: (TermBearer & { sourceName: string })[];
  target: string | null;
  /** The translations by the gender of the bearer; for one that is not there the target stands. */
  forms: Partial<Record<FormGender, string>>;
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

/** A form of a term's translation as a field of its own, in a change and among a human's marks. */
export type FormField = `forms.${FormGender}`;

/** A project's facts as one language of its translation has them. */
export interface FactsView {
  /** Raised by one with every change; 0 while the project has never had a fact. */
  version: number;
  characters: CharacterView[];
  terms: TermView[];
  addresses: AddressView[];
}

/** Who narrates a scene, as far as somebody has said it. */
export interface NarratorView {
  /** Empty too when a human said that he leaves it open: `humanFields` names it then. */
  person: NarratorPerson | null;
  /**
   * The one who says «I», with the name of his card. Empty when he is none of the characters, and
   * also when only the person was said and nobody has said who: `humanFields` names `characterId`
   * in the first case alone.
   */
  character: { id: string; sourceName: string } | null;
  humanFields: string[];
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
 * The fact, and what its fields are to hold: null empties one, and one left out stays as it is.
 * Whether a card is a role, its gender and its description are the same for every language. A role
 * has no gender, and none is emptied by itself: the change that makes a card with a gender a role is
 * refused unless it sets `gender: null` too, and so is one that gives a role a gender. An emptied
 * form of address says that the voice keeps no fixed one.
 *
 * What a term names and whom it is said of are the same for every language too. `bearers` takes the
 * place of the whole list, whose order says nothing. Of `forms`, each gender is a field of its own,
 * `forms.female` in a change and among a human's marks.
 *
 * Who narrates a scene is asked for by the scene: the first word about it makes the fact. Only the
 * first person is a character's, so a change that would leave another one with a card is refused.
 */
export type FactWrite =
  | {
      fact: 'character';
      id: string;
      set: {
        isRole?: boolean;
        gender?: Gender | null;
        description?: string | null;
        name?: string | null;
        manner?: string | null;
        note?: string | null;
      };
    }
  | {
      fact: 'term';
      id: string;
      set: {
        termKind?: TermKind | null;
        bearers?: Bearer[];
        target?: string | null;
        forms?: TermForms;
        note?: string | null;
      };
    }
  | { fact: 'address'; id: string; set: { form?: string | null } }
  | {
      fact: 'narrator';
      sceneId: string;
      set: { person?: NarratorPerson | null; characterId?: string | null };
    };

/**
 * What was changed in one row of a fact: only the fields that hold another value since, or that
 * became the human's with the value they held.
 */
export interface AppliedChange {
  changeId: string;
  factId: string;
  fact: FactKind;
  /** Null for what the original says of the fact. */
  language: string | null;
  /** Null when the language said nothing of the fact yet, or the fact was not there. */
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  /** The fields of the row a human had set before this change; none when the row was not there. */
  humanBefore: readonly string[];
}

/**
 * What became of a change. `changed` gives the version the project's facts have since, a change
 * for each row, the original's first, how many different lines they touch, whatever the number of
 * languages, and how many open questions about the facts were settled with it. They are all that
 * the facts answer by then, one that a fact made earlier answered too: code that makes a fact
 * beside open questions has to settle them itself. `unchanged`: every field sent holds the value
 * and is the human's already, so nothing is written. Nothing is written with a refusal either.
 * `not_found`: the project has no such fact of the kind, or no such scene.
 * `no_facts`: the project has never had a fact, and a narrator is none to begin with.
 * `value_refused`: a value is none the program keeps, or none this project can: a bearer whose card
 * or scenes are not its own, a role with a gender, a character who narrates in a person other than
 * the first.
 */
export type FactChanged =
  | { kind: 'changed'; version: number; changes: AppliedChange[]; lines: number; settled: number }
  | { kind: 'unchanged' }
  | {
      kind: 'refused';
      reason:
        | 'project_not_found'
        | 'not_found'
        | 'no_facts'
        | 'language_not_in_project'
        | 'value_refused';
    };
