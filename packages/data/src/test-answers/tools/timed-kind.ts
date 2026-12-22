import type { JobKind } from '../../queue/index.ts';
import type { Works } from '../types/answers.ts';
import { waitFor } from './ask-series.ts';

/**
 * A kind of the junior role whose works count themselves and wait a second and up to 350 ms more,
 * by their job's id. A work counts itself ended when its wait has resolved, so an aborted one is
 * not counted. The window of the works is set for a run of so many jobs, so many at once.
 */
export function timedKind(more: { name: string; atOnce: number; jobs: number }): {
  kind: JobKind;
  works: Works;
} {
  const { name, atOnce, jobs } = more;
  const works: Works = {
    begun: 0,
    ended: 0,
    underWay: 0,
    mostUnderWay: 0,
    windowStart: undefined,
    windowEnd: undefined,
  };
  const kind: JobKind = {
    name,
    role: 'junior',
    work: async (context) => {
      works.begun += 1;
      works.underWay += 1;
      works.mostUnderWay = Math.max(works.mostUnderWay, works.underWay);
      if (works.begun === atOnce) {
        works.windowStart = performance.now();
      }
      try {
        await waitFor(1000 + (context.claimed.job.id % 8) * 50, context.signal);
        works.ended += 1;
        if (works.ended === jobs - atOnce + 1) {
          works.windowEnd = performance.now();
        }
      } finally {
        works.underWay -= 1;
      }
      return { kind: 'done', write: async () => {} };
    },
  };
  return { kind, works };
}
