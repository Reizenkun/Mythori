import type { CheckMarkKind } from '@mythori/shared/types/check/translation-check.ts';
import type { AskedFix, CheckedLine, ConfirmRow } from '../types/check.ts';

// What the requests of a check show of the scene, after the rules of `check-prompts.ts`: the facts
// of the game first, as the translator is told them, then the lines. The form was measured on real
// models with those rules, and changes only as they do.

/** A mark as the note a model is given with the line it is on. */
export function noteOf(mark: { kind: CheckMarkKind; problem: string; hint: string }): string {
  return `checker (${mark.kind}): ${mark.problem} Hint: ${mark.hint}`;
}

/** Asks what is wrong with the lines. */
export function checkRequest(sections: readonly string[], lines: readonly CheckedLine[]): string {
  return [...sections, `# Lines to check\n${rowsOf(lines)}`].join('\n\n');
}

/** Asks for some lines anew. `context`: the lines around them, themselves included. */
export function fixRequest(
  sections: readonly string[],
  context: readonly CheckedLine[],
  asked: readonly AskedFix[],
): string {
  const wanted = asked.map(({ n, notes, tried }) => {
    const attempt = tried === undefined ? [] : [`The translator's attempt, not accepted: ${tried}`];
    return [`## Line ${n}`, ...notes.map((note) => `- ${note}`), ...attempt].join('\n');
  });
  return [
    ...sections,
    `# The scene as it stands (context; return none of these)\n${rowsOf(context)}`,
    `# Lines to translate anew, each with its notes\n${wanted.join('\n\n')}`,
  ].join('\n\n');
}

/** Asks whether each new text does what the notes on its line ask. */
export function confirmRequest(sections: readonly string[], rows: readonly ConfirmRow[]): string {
  const shown = rows.map(({ line, notes, fixed }) =>
    [
      `## Line ${line.n}`,
      `Source: ${who(line)}${line.source}`,
      `Before: ${line.text}`,
      ...notes.map((note) => `Note: ${note}`),
      `New: ${fixed}`,
    ].join('\n'),
  );
  return [...sections, ...shown].join('\n\n');
}

const rowsOf = (lines: readonly CheckedLine[]) =>
  lines.map((line) => `${line.n}. ${who(line)}${line.source}\n   = ${line.text}`).join('\n');

/** Who says the line; for one nobody is named for, what kind it is, unless it is narration. */
function who({ speaker, kind }: CheckedLine): string {
  if (speaker) {
    return `[${speaker}] `;
  }
  return kind === 'narration' ? '' : `[${kind}] `;
}
