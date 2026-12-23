import type { LineKind } from '../../schemas/project/normalized.ts';
import type { PlaceRules } from '../projects.ts';

/** A text of a line as the place that shows it gets it. */
export interface PlacedText {
  text: string;
  kind: LineKind;
  /** What the engine reads as markup and does not show, each written as it stands in the text. */
  tokens: readonly string[];
}

export interface TextPiece {
  text: string;
  isToken: boolean;
}

/** What a text breaks in the rules of its place. */
export type PlaceRuleIssue =
  | { code: 'place.forbidden_character'; character: string }
  | { code: 'place.forbidden_first_character'; character: string }
  | { code: 'place.leading_digit'; meaning: string }
  | { code: 'place.name_space' }
  | { code: 'place.over_capacity'; glyphs: number; limit: number };

export type PlaceRuleCode = PlaceRuleIssue['code'];

export type PlaceReplacement = NonNullable<PlaceRules['replacements']>[number];

export interface ReplacedText {
  text: string;
  /** One for each character replaced, in the order of the text. */
  changes: PlaceReplacement[];
}

/** A rule a place can have and no check reads yet. */
export type UncheckedRule =
  | 'capacity.perMessage.bytes'
  | 'capacity.perLogRecord.glyphs'
  | 'capacity.perLogRecord.bytes'
  | 'joinRule';
