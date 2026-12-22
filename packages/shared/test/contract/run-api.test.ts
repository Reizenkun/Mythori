import { describe, expect, test } from 'vitest';
import {
  JOBS_AT_WORK_LIMIT,
  runAction,
  runSnapshot,
  runStateAnswer,
} from '../../src/contract/run-api.ts';
import { eventKinds } from '../../src/schemas/events.ts';

const snapshot = { lastEventId: 0, run: null, jobsAtWork: jobsAtWork(1) };

function jobsAtWork(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    kind: 'translate',
    scope: `scene ${index}`,
  }));
}

describe('runAction', () => {
  test.each(['start', 'pause', 'resume', 'stop'])('takes %s', (action) => {
    expect(runAction.parse(action)).toBe(action);
  });

  test('refuses an end: nothing outside the program ends a run', () => {
    expect(runAction.safeParse('end').success).toBe(false);
  });
});

test('the answer to a control call is the payload of run.state itself', () => {
  expect(runStateAnswer).toBe(eventKinds['run.state'].payload);
});

describe('runSnapshot', () => {
  test('takes a workspace that never had a run, with as many jobs at work as the limit', () => {
    const full = { ...snapshot, jobsAtWork: jobsAtWork(JOBS_AT_WORK_LIMIT) };
    expect(runSnapshot.parse(full)).toEqual(full);
  });

  test.each([
    { name: 'a job at work past the limit', changed: { jobsAtWork: jobsAtWork(101) } },
    { name: 'a negative id of the last event', changed: { lastEventId: -1 } },
  ])('refuses $name', ({ changed }) => {
    expect(runSnapshot.safeParse({ ...snapshot, ...changed }).success).toBe(false);
  });
});
