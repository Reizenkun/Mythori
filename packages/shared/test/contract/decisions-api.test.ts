import { describe, expect, test } from 'vitest';
import { checkAnswer, FACTS_CHECK_PATH } from '../../src/contract/decisions-api.ts';
import type { CheckAnswer } from '../../src/types/project/decisions-api.ts';

describe('the check of the facts', () => {
  const answer: CheckAnswer = { opened: 2, settled: 0, open: 3 };

  test('is asked for beside the facts of the project', () => {
    expect(FACTS_CHECK_PATH).toBe('/api/projects/:projectId/facts/check');
  });

  test('answers with the three numbers of decisions', () => {
    expect(checkAnswer.parse(answer)).toEqual(answer);
  });

  test.each([
    { name: 'a number below zero', changed: { opened: -1 } },
    { name: 'a part of a decision', changed: { settled: 0.5 } },
    { name: 'no number of the open ones', changed: { open: undefined } },
  ])('does not answer with $name', ({ changed }) => {
    expect(checkAnswer.safeParse({ ...answer, ...changed }).success).toBe(false);
  });
});
