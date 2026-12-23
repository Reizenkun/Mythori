import { MISSED_AT_LIMIT, sceneProgress } from '@mythori/shared/contract/projects-api.ts';
import { z } from 'zod';
import type { JobCheckpoint } from '../../queue/index.ts';
import type { MissedReason, SceneProgress, UnwrittenReason } from '../types/scene-job.ts';
import type { AskedLine } from '../types/translation.ts';

/** What stands between the numbers of the missed lines: a checkpoint holds no list. */
const SEPARATOR = ',';

const { refused, cutOff, unreadable, outdated, sourceLeft, requestMark, reasoningLeftOut } =
  sceneProgress.shape;
const storedProgress = sceneProgress.extend({
  // A checkpoint written before these were counted has none of them.
  refused: refused.default(0),
  cutOff: cutOff.default(0),
  unreadable: unreadable.default(0),
  outdated: outdated.default(0),
  sourceLeft: sourceLeft.default(0),
  requestMark: requestMark.default(0),
  reasoningLeftOut: reasoningLeftOut.default(0),
  missedAt: z
    .string()
    .transform((numbers) => numbers.split(SEPARATOR).filter(Boolean).map(Number))
    .pipe(sceneProgress.shape.missedAt),
});

/** Where a job that has gone through no line stands. */
export const NO_PROGRESS: Readonly<SceneProgress> = {
  next: 0,
  written: 0,
  kept: 0,
  missed: 0,
  refused: 0,
  cutOff: 0,
  unreadable: 0,
  outdated: 0,
  sourceLeft: 0,
  requestMark: 0,
  reasoningLeftOut: 0,
  missedAt: [],
};

/** What became of the open lines of one chunk: each is counted once. */
interface ChunkCounts {
  /** The position the job goes on from after the chunk. */
  next: number;
  written: number;
  kept: number;
  missed: readonly AskedLine[];
  /** Why, when the request as a whole failed: every line of `missed` is counted under it too. */
  reason?: MissedReason;
  /** How many lines of `missed` the write left unwritten for each reason; none when left out. */
  unwritten?: Partial<Record<UnwrittenReason, number>>;
}

/** The progress with the chunk's counts added. */
export function progressAfter(progress: SceneProgress, chunk: ChunkCounts): SceneProgress {
  const { next, written, kept, missed, reason, unwritten = {} } = chunk;
  const numbers = missed.map(({ position }) => position + 1).sort((one, other) => one - other);
  const after = {
    ...progress,
    next,
    written: progress.written + written,
    kept: progress.kept + kept,
    missed: progress.missed + missed.length,
    outdated: progress.outdated + (unwritten.outdated ?? 0),
    sourceLeft: progress.sourceLeft + (unwritten.sourceLeft ?? 0),
    requestMark: progress.requestMark + (unwritten.requestMark ?? 0),
    missedAt: [...progress.missedAt, ...numbers].slice(0, MISSED_AT_LIMIT),
  };
  return reason === undefined ? after : { ...after, [reason]: progress[reason] + missed.length };
}

export function checkpointOf({ missedAt, ...counts }: SceneProgress): JobCheckpoint {
  return { ...counts, missedAt: missedAt.join(SEPARATOR) };
}

/** The progress the job's checkpoint holds; null for a job that wrote none yet. */
export function progressOf(checkpoint: unknown): SceneProgress | null {
  return checkpoint === null ? null : storedProgress.parse(checkpoint);
}
