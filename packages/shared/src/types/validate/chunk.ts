import type { Leavable } from './tags.ts';

export interface ChunkLine {
  n: number;
  source: string;
  kind: string;
  /** Names the speaker may be shown as; the translation must not start with them. */
  speakerNames?: string[];
  /** Forms the glossary forbids for the terms this line holds, with what the glossary writes for the term. */
  forbidden?: ForbiddenForm[];
  /** Who says the line: a sentence cut across two lines is one speaker's (validate/cut-sentence.ts). */
  speaker?: string | null;
  /**
   * Which place of its scene the line comes from, when one answer holds lines
   * of several places: the last line of one place and the first of the next
   * are no neighbours. Places that touch are one.
   */
  part?: number;
}

/** A form of a glossary term the translation must not write: `form` for `source`, where the glossary writes `target`. */
export interface ForbiddenForm {
  source: string;
  target: string;
  form: string;
  /** The characters' names: a word nearer one of them is theirs, not the form (validate/name-forms.ts). */
  others?: string[];
}

export interface ChunkIssue {
  n: number | null;
  code:
    | 'chunk.missing_line'
    | 'chunk.extra_line'
    | 'chunk.duplicate_line'
    | 'chunk.order'
    | 'chunk.shifted'
    | 'chunk.cut_sentence'
    | 'chunk.out_of_step'
    | 'line.empty'
    | 'line.source_left'
    | 'line.foreign_script'
    | 'line.mixed_script_word'
    | 'line.placeholder_lost'
    | 'line.tag_lost'
    | 'line.markup_added'
    | 'line.repetition'
    | 'line.too_long'
    | 'line.too_short'
    | 'line.cut_off'
    | 'line.model_note'
    | 'line.soft_refusal'
    | 'line.speaker_prefix'
    | 'line.line_break'
    | 'line.kind_echo'
    | 'line.identifier_changed'
    | 'line.both_forms'
    | 'line.placeholder_invented'
    | 'line.placeholder_ending'
    | 'line.forbidden_form';
  detail?: string;
}

export interface ValidateOptions {
  /** Words or patterns that may legitimately stay in another script. */
  allowForeign?: string[];
  /** The translation's language (BCP 47, e.g. "ko", "zh-Hans"): its own script is never foreign. */
  target: string;
  /** The original's language (BCP 47): what is left of it, and how long a translation should be, follow it. */
  source: string;
  /** The game's tags a translation need not keep, as the project's adapter tells them; unset, only a reading left out whole is let go (validate/tags.ts). */
  leavable?: Leavable;
}
