import { reasonOf } from '../../errors/index.ts';
import type { EndedRun } from '../types/runs.ts';

/**
 * Thrown by RunControl.end when the run's end is written and not all of it was announced.
 * 'state': the state's event failed, and the report's was not tried.
 * 'report': the state's event was published, and the report's failed.
 * The hub's error is its cause. When it says that the event may be stored or not, the clients
 * connected then have heard of it all the same, without an id.
 */
export class EndNotAnnouncedError extends Error {
  readonly ended: EndedRun;
  readonly what: 'state' | 'report';

  constructor(ended: EndedRun, what: 'state' | 'report', cause: unknown) {
    const unannounced = what === 'state' ? 'its state and its report were' : 'its report was';
    super(`run ${ended.run.id} ended, but ${unannounced} not announced: ${reasonOf(cause)}`, {
      cause,
    });
    this.name = 'EndNotAnnouncedError';
    this.ended = ended;
    this.what = what;
  }
}
