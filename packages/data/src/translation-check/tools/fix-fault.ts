import { translationText } from '@mythori/shared/schemas/project/projects.ts';
import type { LineIssue } from '@mythori/shared/types/project/projects-api.ts';
import type { FixFault } from '../types/check.ts';

/** A line's new text, and what it is judged against. */
interface FixedLine {
  /** What the model wrote; undefined when its answer has nothing for the line. */
  text: string | undefined;
  /** The translation the notes are on. */
  current: string;
  /** The marks the game reads in the line. */
  tokens: readonly string[];
  /** What the checks of every translation find in a text. */
  issues: (text: string) => readonly LineIssue[];
}

/** What code alone finds wrong with a line's new text, the first of all it could name; else null. */
export function fixFault({ text, current, tokens, issues }: FixedLine): FixFault | null {
  if (text === undefined) {
    return 'no_answer';
  }
  if (!translationText.safeParse(text).success) {
    return 'text_refused';
  }
  if (text.trim() === current.trim()) {
    return 'unchanged';
  }
  if (!tokensKept(tokens, current, text)) {
    return 'tokens_changed';
  }
  return issues(text)[0]?.code ?? null;
}

/**
 * Whether the new text holds each mark of the game as often as the translation it replaces. That
 * one is the measure, not the original: a translation may say a name twice or leave it out.
 */
export function tokensKept(tokens: readonly string[], current: string, next: string): boolean {
  return tokens.every((token) => timesIn(current, token) === timesIn(next, token));
}

const timesIn = (text: string, token: string) => text.split(token).length - 1;
