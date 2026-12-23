import { CHECK_NOTE_LIMIT } from '@mythori/shared/schemas/project/translation-check.ts';
import type {
  CheckOutput,
  ItemsOutput,
  VerifyOutput,
} from '@mythori/shared/types/check/translation-check.ts';
import { firstSlip } from '../../translation/index.ts';
import type { AskedLine, NewMark, ReadConfirms, ReadTexts } from '../types/check.ts';

// What is taken of a model's answer. A line nobody asked about is passed over: the model saw it,
// if at all, only as the context of the others.

/** The marks on the lines asked about. One that does not say what is wrong marks nothing. */
export function marksOf(asked: readonly AskedLine[], issues: CheckOutput['issues']): NewMark[] {
  const lineOfNumber = new Map(asked.map((line) => [line.n, line]));
  return issues.flatMap(({ n, kind, problem, hint }) => {
    const line = lineOfNumber.get(n);
    if (line === undefined || problem.trim() === '') {
      return [];
    }
    const { lineId, seq, sourceRevision } = line;
    return [{ lineId, kind, problem: cut(problem), hint: cut(hint), seq, sourceRevision }];
  });
}

/**
 * The new texts of the lines asked for. A number with two different texts is a slip, as in the
 * translator's answer: from it on each text may be the next line's, so none of them is taken.
 */
export function textsOf(asked: readonly number[], items: ItemsOutput['items']): ReadTexts {
  const itemsAsked = items.filter(({ n }) => asked.includes(n));
  const slip = firstSlip(itemsAsked);
  const beforeSlip = itemsAsked.filter(({ n }) => n < slip);
  return {
    texts: new Map(beforeSlip.map(({ n, text }) => [n, text])),
    slipped: new Set(asked.filter((n) => n >= slip)),
  };
}

/** What the answer says of each line asked about: whether its new text meets its notes. */
export function confirmsOf(
  asked: readonly number[],
  results: VerifyOutput['results'],
): ReadConfirms {
  const met = new Set<number>();
  const unmet = new Set<number>();
  const unanswered = new Map<number, 'no_answer' | 'conflict'>();
  for (const number of asked) {
    const said = new Set(results.filter(({ n }) => n === number).map((result) => result.met));
    if (said.size === 1) {
      (said.has(true) ? met : unmet).add(number);
    } else {
      unanswered.set(number, said.size === 0 ? 'no_answer' : 'conflict');
    }
  }
  return { met, unmet, unanswered };
}

const cut = (text: string) => [...text].slice(0, CHECK_NOTE_LIMIT).join('');
