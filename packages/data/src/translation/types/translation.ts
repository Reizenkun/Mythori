import type { LineView } from '@mythori/shared/types/project/projects-api.ts';
import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';

/** What the rules for the translator depend on. */
export interface PromptLanguages {
  /** The original's language by its English name, as the prompt names it. */
  sourceLang: string;
  targetLang: string;
  /** The original's language as a BCP 47 tag ("ja", "en"): rules for its names come with it. */
  sourceTag: string;
  /** The target language as a BCP 47 tag ("en", "zh-Hans"): the rules ask for its quotes and its conventions. */
  targetTag: string;
  /** The project's own rules, which win over the program's; empty when it has none. */
  styleGuide: string;
}

export type ListedCharacter = Pick<PromptName, 'source' | 'target' | 'note'>;

export interface ListedTerm {
  source: string;
  target: string;
  note: string | null;
}

/** The names a request lists. */
export interface NamesInChunk {
  characters: ListedCharacter[];
  glossary: ListedTerm[];
}

/** A line shown to the translator as context. */
export interface ContextLine {
  /** The speaker's name as the prompt gives it; null for none. */
  speaker: string | null;
  source: string;
}

export interface TranslatedLine extends ContextLine {
  translation: string;
}

/** A line the translator is asked for. */
export interface ChunkLine extends ContextLine, Pick<LineView, 'kind'> {
  /** Its number in the request, from 1. */
  n: number;
}

/** What one request tells of the scene. */
export interface TranslatePromptInput extends NamesInChunk {
  /** The lines before the chunk that have a translation. */
  previous: TranslatedLine[];
  chunk: ChunkLine[];
  /** The lines after the chunk. */
  following: ContextLine[];
}
