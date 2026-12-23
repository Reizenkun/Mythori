import { WORK_CHANNEL } from '@mythori/shared/schemas/events.ts';
import { reasonOf } from '../../../errors/index.ts';
import type { EventHub } from '../../../events/index.ts';
import type { FaultSink } from '../../types/dispatcher.ts';
import type { ReturnedJob } from '../../types/lead.ts';

/**
 * Sends the fleeting `job.ended` of a job that left work without a run: a screen that read the job
 * at work before reads its snapshot again. One that cannot be sent is a fault. Never throws, for a
 * sink of its type.
 */
export function announceLeft(
  told: { hub: Pick<EventHub, 'transient'>; onFault: FaultSink },
  job: ReturnedJob,
): void {
  const { id, workspaceId, kind, scope } = job;
  try {
    told.hub.transient({
      workspaceId,
      channel: WORK_CHANNEL,
      type: 'job.ended',
      payload: { id, kind, scope },
    });
  } catch (error) {
    const named = `job ${id} of kind ${kind}, scope ${JSON.stringify(scope)}`;
    const message = `${named}: job.ended was not sent: ${reasonOf(error)}`;
    told.onFault({ where: 'event', message, cause: error, jobId: id });
  }
}
