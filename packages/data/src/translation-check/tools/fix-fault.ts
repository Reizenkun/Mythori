import { translationText } from '@mythori/shared/schemas/project/projects.ts';
import type { LineIssue } from '@mythori/shared/types/project/projects-api.ts';
import type { FixFault } from '../types/check.ts';

/** A line's new text, and what it is judged against. */
interface FixedLine {
  /** What the model wrote; undefined when its answer has nothing for the line. */
  text: string | undefined;
  /** The translation the notes are on. */
  current: string;
  /** What the checks of every translation find in a text. */
  issues: (text: string) => readonly LineIssue[];
}

/** What code alone finds wrong with a line's new text, the first of all it could name; else null. */
export function fixFault({ text, current, issues }: FixedLine): FixFault | null {
  if (text === undefined) {
    return 'no_answer';
  }
  if (!translationText.safeParse(text).success) {
    return 'text_refused';
  }
  if (text.trim() === current.trim()) {
    return 'unchanged';
  }
  return issues(text)[0]?.code ?? null;
}
