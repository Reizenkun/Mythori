import type { JobKind } from '@mythori/data/queue/index.ts';
import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
import type { EchoRequest } from './echo-service.ts';
import type { RealProgram } from './real-program.ts';
import type { RowsRead } from './scans.ts';

/** A job as the run's snapshot and the events name it. */
type JobIdentity = RunSnapshot['jobsAtWork'][number];

/** A job of the proof's own kind, which fails through the echo service. */
export interface CallingJob {
  kind: JobKind;
  /** Makes the job's calling point on the program's database and puts the job into the queue. */
  add(program: RealProgram): Promise<JobIdentity>;
  /** Lets the job go on after its first call. */
  release(): void;
  /** What went wrong beside the plan: a fault of the calling point, a job not released in time. */
  troubles: string[];
}

/** What the run of the job left, read at its role's hold and after its end. */
export interface RunTraces {
  runId: number;
  job: JobIdentity;
  atHold: RunSnapshot;
  rowsAtHold: RowsRead;
  ended: RunSnapshot;
  /** The body of the events' answer, from the first stored event to the run's report. */
  events: string;
  /** Every call of the log, in the order the calls were written. */
  calls: { outcome: string; errorDetail: string | null; response: string | null }[];
  jobRow: { status: string; errorClass: string | null; closedReason: string | null };
  /** The requests for an answer of a model that had come to the echo service by the run's end. */
  chat: EchoRequest[];
}

/** Whether a text holds the words the echo service was given, and the mark in the key's place. */
interface Said {
  hasWords: boolean;
  hasMark: boolean;
}

/**
 * The traces as counts, booleans, names of keys and texts with no piece of a key: a difference
 * prints no key.
 */
export interface JobFacts {
  /** The job's troubles, as they were told. */
  troubles: string[];
  /** The role's hold in the snapshot read while the job was at work. */
  hold: (Said & { reason: string }) | null;
  isAtWork: boolean;
  holdRowWasRead: boolean;
  /** Each call's row: the failure's detail, and the body the service answered with. */
  calls: { outcome: string; errorDetail: Said; response: Said }[];
  job: Said & { status: string; errorClass: string | null };
  report: {
    failed: number;
    reasons: (Said & { of: string; errorClass: string | null; count: number })[];
  } | null;
  ended: { isThisRun: boolean; state: string } | null;
  holdEvent: { field: string; hasId: boolean } | null;
  /** The failures of the job, as the events tell them. */
  failures: { code: string; isFinal: boolean; hasId: boolean }[];
  reportEvent: { hasId: boolean; isThisRun: boolean; isSnapshotReport: boolean } | null;
  /** The loop's lines about a work that threw. */
  thrownLines: Said[];
  /** The requests for an answer of a model that came to the echo service. */
  chat: { header: string | null; wasEchoed: boolean; key: string }[];
}
