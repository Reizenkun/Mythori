import type { CastEvidence } from '../types/cast.ts';

// The question of who is a man and who is a woman. Its words change by a measurement on real
// models, never by how they read.

/** The languages go by the names the prompt calls them. */
export function castSystemPrompt(input: { sourceLang: string; targetLang: string }): string {
  return [
    `You read what a game in ${input.sourceLang} says of its characters, for a translation into ${input.targetLang}, where verbs and adjectives can agree with a person's gender.`,
    'Each character below comes with numbered lines from the game: what describes them, what others say of them, what they say themselves.',
    'Return JSON: {"characters":[{"id":"…","gender":"m","line":3}]} with one item per character, "m", "f" or "unknown".',
    '- A gender needs a line that shows it about this very person: a pronoun for them, a word such as girl or father, a form of speech that marks it. "line" is that line\'s number.',
    "- A name shows nothing, and a pronoun in a line may be somebody else's: read who it is about.",
    '- Nothing shows it: "unknown", with line 0. A wrong gender would go through the whole translation; unknown costs nothing.',
  ].join('\n');
}

export function castUserPrompt(characters: CastEvidence[]): string {
  return characters.map(characterSection).join('\n\n');
}

function characterSection({ id, names, lines }: CastEvidence): string {
  const otherNames = names.filter((name) => name !== id);
  const also = names.length > 1 ? ` (also ${otherNames.join(', ')})` : '';
  const rows = lines.map(({ n, text }) => `${n}. ${text}`);
  return [`# ${id}${also}`, ...rows].join('\n');
}
