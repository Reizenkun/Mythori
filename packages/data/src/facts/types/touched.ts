import type { LineKind } from '@mythori/shared/schemas/project/normalized.ts';
import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import type { SpeakerState } from '@mythori/shared/types/projects.ts';
import type { AddressView } from './facts.ts';

/** A line as the search for the lines of a changed fact reads it. */
export interface TouchLine {
  id: string;
  /** Null for a line of no scene. */
  sceneId: string | null;
  kind: LineKind;
  speakerState: SpeakerState;
  /** The speaker as the files name him; null for none. */
  speaker: string | null;
  source: string;
  /** The speaker's name as the player sees it, when it differs. */
  speakerDisplay: string | null;
}

type CardNames = Pick<PromptName, 'source' | 'aliases'>;

/** What the lines say or name of a changed fact, as the original writes it. */
export type ChangedFact =
  /**
   * A character's card, those of all the other characters, the sources of its titles (the terms
   * that name a person and are said of it) and of all the terms, and the ids of the scenes it
   * narrates.
   */
  | {
      fact: 'character';
      card: CardNames;
      others: readonly CardNames[];
      titles: readonly string[];
      terms: readonly string[];
      narrated: readonly string[];
    }
  /** A term, and what else the originals name: every name of a character and every other term. */
  | { fact: 'term'; source: string; others: readonly string[] }
  | { fact: 'address'; voice: AddressView['voice'] }
  | { fact: 'narrator'; sceneId: string };

/** Which lines say or name a fact themselves. */
export type Touch =
  /** Those of a speaker. */
  | { by: 'speaker'; designation: string }
  /**
   * Those whose text names a character and that the character does not say itself; `otherNames`
   * are the names of all the other characters.
   */
  | {
      by: 'names';
      designation: string;
      ownNames: readonly string[];
      otherNames: readonly string[];
    }
  /**
   * Those that hold a term outside a longer name or term of `others`, in the text or in the name
   * the speaker is shown under.
   */
  | { by: 'term'; source: string; others: readonly string[] }
  /** Those of the kind that nobody speaks. A line whose speaker the files do not name is none. */
  | { by: 'unspoken'; lineKind: LineKind }
  /** Those of the scenes' narration that nobody speaks. */
  | { by: 'narration'; sceneIds: ReadonlySet<string> };
