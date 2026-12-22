import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { expect, test, vi } from 'vitest';
import type { EventHub } from '../../../../events/index.ts';
import { announceLeft } from '../../../tools/dispatcher/job-left.ts';
import type { ReturnedJob } from '../../../types/lead.ts';
import { faultList } from './work-bench.ts';

const JOB: ReturnedJob = { id: 7, workspaceId: 'workspace-a', kind: 'check', scope: 'scene "1"' };

test('sends the fleeting event of the job to its workspace on the work channel, and nothing more', () => {
  const transient = vi.fn<EventHub['transient']>();
  const { faults, onFault } = faultList();
  // A whole row of the queue holds more than the event may.
  const job = { ...JOB, attempts: 2 };

  announceLeft({ hub: { transient }, onFault }, job);

  expect(transient.mock.calls).toStrictEqual([
    [
      {
        workspaceId: 'workspace-a',
        channel: WORK_CHANNEL,
        type: 'job.ended',
        payload: { id: 7, kind: 'check', scope: 'scene "1"' },
      },
    ],
  ]);
  expect(faults).toEqual([]);
});

test.each<{ case: string; thrown: unknown; reason: RegExp }>([
  { case: 'an error', thrown: new Error('a listener broke'), reason: /^a listener broke$/ },
  { case: 'null', thrown: null, reason: /\S/ },
])(
  'an event that cannot be sent, with $case thrown, is one fault of the job with its reason',
  ({ thrown, reason }) => {
    const transient = vi.fn<EventHub['transient']>(() => {
      throw thrown;
    });
    const { faults, onFault } = faultList();

    announceLeft({ hub: { transient }, onFault }, JOB);

    const named = 'job 7 of kind check, scope "scene \\"1\\""';
    const words = `${named}: job.ended was not sent: `;
    expect(faults).toEqual([
      { where: 'event', message: expect.stringContaining(words), cause: thrown, jobId: 7 },
    ]);
    expect(faults[0]?.message.slice(words.length)).toMatch(reason);
  },
);
