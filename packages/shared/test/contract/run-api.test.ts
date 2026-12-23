import { describe, expect, test } from 'vitest';
import {
  JOBS_AT_WORK_LIMIT,
  runAction,
  runSnapshot,
  runStateAnswer,
} from '../../src/contract/run-api.ts';
import { eventKinds } from '../../src/schemas/events.ts';

const snapshot = { lastEventId: 0, run: null, jobsAtWork: jobsAtWork(1), holds: [] };
const hold = { field: 'junior', reason: 'transient', detail: 'HTTP 503', since: 1, retryAt: 2 };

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

  test('takes a waiting role with a time to try again and one without', () => {
    const endless = {
      field: 'strong',
      reason: 'a reason no list names',
      detail: null,
      since: 1,
      retryAt: null,
    };
    const waiting = { ...snapshot, holds: [hold, endless] };
    expect(runSnapshot.parse(waiting)).toEqual(waiting);
  });

  test.each([
    { name: 'a job at work past the limit', changed: { jobsAtWork: jobsAtWork(101) } },
    { name: 'a negative id of the last event', changed: { lastEventId: -1 } },
    { name: 'more holds than model fields', changed: { holds: Array(6).fill(hold) } },
    { name: 'a hold of no model field', changed: { holds: [{ ...hold, field: 'senior' }] } },
    { name: 'no list of holds', changed: { holds: undefined } },
    {
      name: 'a hold with no detail',
      changed: { holds: [{ field: 'junior', reason: 'transient', since: 1, retryAt: 2 }] },
    },
  ])('refuses $name', ({ changed }) => {
    expect(runSnapshot.safeParse({ ...snapshot, ...changed }).success).toBe(false);
  });
});
