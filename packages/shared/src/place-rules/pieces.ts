import type { TextPiece } from '../types/project/place-rules.ts';

/**
 * A text cut into its tokens and what stands between them; the pieces joined give the text back.
 * A token is a literal string, and the longest one that fits at a position is taken there.
 */
export function textPieces(text: string, tokens: readonly string[]): TextPiece[] {
  const longestFirst = [...new Set(tokens)]
    .filter((token) => token !== '')
    .sort((one, other) => other.length - one.length);
  const pieces: TextPiece[] = [];
  let plainFrom = 0;
  let at = 0;
  while (at < text.length) {
    const token = longestFirst.find((candidate) => text.startsWith(candidate, at));
    if (token === undefined) {
      at += 1;
      continue;
    }
    if (at > plainFrom) {
      pieces.push({ text: text.slice(plainFrom, at), isToken: false });
    }
    pieces.push({ text: token, isToken: true });
    at += token.length;
    plainFrom = at;
  }
  if (plainFrom < text.length) {
    pieces.push({ text: text.slice(plainFrom), isToken: false });
  }
  return pieces;
}

/** How many glyphs a text shows: a glyph is one code point, and a token shows none. */
export function glyphCount(text: string, tokens: readonly string[]): number {
  let glyphs = 0;
  for (const piece of textPieces(text, tokens)) {
    if (!piece.isToken) {
      glyphs += [...piece.text].length;
    }
  }
  return glyphs;
}
