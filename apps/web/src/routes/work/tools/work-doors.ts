import { RUN_PATH, runSnapshot } from '@mythori/shared/contract/run-api.ts';
import { request } from '../../../lib/tools/api/index.ts';
import { followEvents } from '../../../lib/tools/events/index.ts';
import type { WorkDoors } from '../types/work.ts';

/** The doors of the real window: the backend's run and its stream of events. */
export function windowWorkDoors(): WorkDoors {
  return {
    snapshot: (signal) => request({ method: 'GET', path: RUN_PATH, answer: runSnapshot, signal }),
    follow: followEvents,
  };
}
