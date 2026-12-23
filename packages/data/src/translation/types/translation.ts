import type { LineKind } from '@mythori/shared/schemas/project/normalized.ts';
import type { TranslationChunkOutput } from '@mythori/shared/schemas/translation.ts';
import type { LineView } from '@mythori/shared/types/project/projects-api.ts';
import type { PromptName } from '@mythori/shared/types/project/prompt-names.ts';
import type { SpeakerState } from '@mythori/shared/types/projects.ts';

/** A line of a scene as a request is made from it. */
export interface RequestLine
  extends Pick<
    LineView,
    'id' | 'position' | 'kind' | 'source' | 'sourceRevision' | 'isClosed' | 'translation'
  > {
  speakerState: SpeakerState;
  /** The speaker as the files name him; null for none. */
  speaker: string | null;
  /** The speaker's name as the player sees it, when it differs. */
  speakerDisplay: string | null;
}

/** What the game's facts tell a request. */
export interface PromptFacts {
  names: PromptName[];
  /** The form of address each kind of lines keeps where nobody speaks them. */
  unspoken: Partial<Record<LineKind, string>>;
}

/** What the facts of a project tell the requests for the lines of one scene. */
export interface ToldFacts extends PromptFacts {
  /** The version of the facts it was read at: 0 for a project that never had one. */
  factsVersion: number;
}

/** What a request for some lines tells of the game's facts, in the words of the translator's. */
export interface SceneFacts {
  /** The characters and the terms the lines hold, each with its heading. One with nothing to list is left out. */
  sections: string[];
  /** The speaker's name of each line as the prompt gives it, by the line's id; null for none. */
  speakerOf: ReadonlyMap<string, string | null>;
}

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

/** A character as a request lists it, with the one of its two notes that fits the request. */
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

/** The translation and the original a line had when the request was made. */
export interface ExpectedLine {
  /** Null when the line had no translation. */
  seq: number | null;
  sourceRevision: number;
}

/** A line a request asks for, and what a write of its answer goes by. */
export interface AskedLine {
  /** Its number in the request, from 1. */
  n: number;
  lineId: string;
  position: number;
  expected: ExpectedLine;
}

/** The positions of a scene from `from` up to `until`, which is not among them. */
export interface LineSpan {
  from: number;
  until: number;
}

export interface SceneRequest {
  /** The lines the prompt asks for, in the order of their numbers. */
  asked: AskedLine[];
  /** The chunk's lines left as they are: a human changed them last, or the program on his word. */
  kept: number;
  /** Null when the chunk has nothing to ask for. */
  prompt: TranslatePromptInput | null;
}

/** One line of the model's answer. */
export type TranslatedItem = TranslationChunkOutput['items'][number];

/** The model's answer set against the lines it was asked for: each is in one of the two. */
export interface AnsweredLines {
  texts: AnsweredLine[];
  /** The lines the answer has no text for that the program can keep. */
  missed: AskedLine[];
}

export interface AnsweredLine {
  line: AskedLine;
  text: string;
}
