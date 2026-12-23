import type { PlacedText, PlaceReplacement, ReplacedText } from '../types/project/place-rules.ts';
import type { PlaceRules } from '../types/projects.ts';
import { textPieces } from './pieces.ts';

/**
 * A text with the replacements of its place made. Each character is replaced at most once, by the
 * first entry of the list that fits it, and a token stays as it is.
 */
export function withPlaceReplacements(placed: PlacedText, rules: PlaceRules): ReplacedText {
  const replacements = rules.replacements ?? [];
  const changes: PlaceReplacement[] = [];
  let text = '';
  for (const piece of textPieces(placed.text, placed.tokens)) {
    if (piece.isToken) {
      text += piece.text;
      continue;
    }
    for (const character of piece.text) {
      const isFirst = text === '';
      const change = replacements.find(
        (entry) => entry.character === character && (entry.where === 'anywhere' || isFirst),
      );
      if (change !== undefined) {
        changes.push(change);
      }
      text += change?.replacement ?? character;
    }
  }
  return { text, changes };
}
