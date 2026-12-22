import { isDeepStrictEqual } from 'node:util';
import { jobs, modelCalls } from '@mythori/data/database/index.ts';
import { KEY_MARK } from '@mythori/data/model-layer/index.ts';
import { runSnapshot, runStateAnswer } from '@mythori/shared/contract/run-api.ts';
import { eventKinds, streamEvent } from '@mythori/shared/schemas/events.ts';
import type { EventPayload, EventType, StreamEvent } from '@mythori/shared/types/events.ts';
import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
import { asc, eq } from 'drizzle-orm';
import { JOB_FIELD, UNANSWERED_WORDS } from './calling-job.ts';
import { REFUSED } from './echo-service.ts';
import { openDataOf } from './real-program.ts';
import { jsonOf, nameOfKey, readEveryRow, shown } from './scans.ts';
import type { EchoService } from './types/echo-service.ts';
import type { RealProgram } from './types/real-program.ts';
import type { Ask } from './types/requests.ts';
import type { CallingJob, JobFacts, RunTraces } from './types/run-journey.ts';

// The part of the journey in which a run works one job whose calls the echo service refuses, and
// what is asserted of it.

/** The longest wait for the role's hold: the loop's look, the claim, the call and the write. */
export const HOLD_LIMIT_MS = 60_000;
/**
 * The longest wait for the run's report once the job goes on: the role's pause of 10 s, the loop's
 * rests of 2 s between its looks, three calls and the run's end.
 */
export const JOB_END_LIMIT_MS = 120_000;

const RUN = '/api/run';
const PING = 'event: ping\n';
const DATA = 'data: ';

/** Who works the job, and through what it is asked for. */
interface Parts {
  ask: Ask;
  echo: EchoService;
  program: RealProgram;
  job: CallingJob;
}

/**
 * Runs the job to its end: the echo service first refuses as a service that fails, so the job's
 * role waits, then as a model that will not answer, so the job fails for good. The job stays at
 * work from its first call until the service refuses the second way: no call goes out between.
 */
export async function workJob(parts: Parts): Promise<RunTraces> {
  const { ask, echo, program, job } = parts;
  // Before the start: a run that finds no job ends at the loop's next look.
  const added = await job.add(program);
  echo.mode = { kind: 'fail', status: 400 };
  const held = await workToHold(parts);
  const events = await eventsTo(ask, 'event: run.report', JOB_END_LIMIT_MS);
  const ended = await snapshotOf(ask);
  const { db } = openDataOf(program);
  const calls = await db
    .select({
      outcome: modelCalls.outcome,
      errorDetail: modelCalls.errorDetail,
      response: modelCalls.response,
    })
    .from(modelCalls)
    .orderBy(asc(modelCalls.id));
  const [jobRow] = await db
    .select({ status: jobs.status, errorClass: jobs.errorClass, closedReason: jobs.closedReason })
    .from(jobs)
    .where(eq(jobs.id, added.id));
  if (jobRow === undefined) {
    throw new Error(`job ${added.id} is gone`);
  }
  return { ...held, job: added, ended, events, calls, jobRow };
}

/** Starts the run, reads what stands while the job's role waits, and lets the job go on. */
async function workToHold({
  ask,
  echo,
  program,
  job,
}: Parts): Promise<Pick<RunTraces, 'runId' | 'atHold' | 'rowsAtHold'>> {
  try {
    const started = await ask(200, 'POST', `${RUN}/:action`, { params: { action: 'start' } });
    const { runId } = runStateAnswer.parse(jsonOf(started.body, started.route));
    await eventsTo(ask, 'event: role.hold', HOLD_LIMIT_MS);
    const atHold = await snapshotOf(ask);
    const rowsAtHold = await readEveryRow(openDataOf(program).db);
    echo.mode = { kind: 'fail', status: 400, words: UNANSWERED_WORDS };
    return { runId, atHold, rowsAtHold };
  } finally {
    // After a failure too: the close of the data waits for the job.
    job.release();
  }
}

/** The body of the events' stream from the first stored event to the one wanted. */
async function eventsTo(ask: Ask, until: string, limitMs: number): Promise<string> {
  const replay = { stream: true, until, lastEventId: '0', limitMs };
  return (await ask(200, 'GET', '/api/events', replay)).body;
}

async function snapshotOf(ask: Ask): Promise<RunSnapshot> {
  const { body, route } = await ask(200, 'GET', RUN);
  return runSnapshot.parse(jsonOf(body, route));
}

/**
 * The traces and what the program and the service saw, as facts that print no key: every text of
 * the program among them is given through shown().
 */
export function factsOf(
  traces: RunTraces,
  seen: {
    journal: readonly string[];
    echo: EchoService;
    job: CallingJob;
    keys: Readonly<Record<string, string>>;
  },
): JobFacts {
  const { atHold, rowsAtHold, jobRow } = traces;
  const { keys } = seen;
  const hold = atHold.holds.find(({ field }) => field === JOB_FIELD);
  const holdRows = rowsAtHold.tables.find(({ name }) => name === 'public.role_holds')?.rows ?? 0;
  const thrown = seen.journal.filter((text) => text.includes('its work threw'));
  const chat = seen.echo.requests.filter(({ path }) => path.endsWith('/chat/completions'));
  return {
    troubles: seen.job.troubles.map((message) => shown(message, keys)),
    hold:
      hold === undefined
        ? null
        : { reason: shown(hold.reason, keys), ...said(hold.detail, REFUSED) },
    isAtWork: atHold.jobsAtWork.some((job) => isDeepStrictEqual(job, traces.job)),
    holdRowWasRead: holdRows > 0,
    calls: traces.calls.map(({ outcome, errorDetail, response }, index) => {
      const words = index === 0 ? REFUSED : UNANSWERED_WORDS;
      return {
        outcome: shown(outcome, keys),
        errorDetail: said(errorDetail, words),
        response: said(response, words),
      };
    }),
    job: {
      status: shown(jobRow.status, keys),
      errorClass: shown(jobRow.errorClass, keys),
      ...said(jobRow.closedReason, UNANSWERED_WORDS),
    },
    ...runFacts(traces, keys),
    ...eventFacts(traces, keys),
    thrownLines: thrown.map((text) => said(text, UNANSWERED_WORDS)),
    chat: chat.map(({ header, wasEchoed, key }) => ({
      header,
      wasEchoed,
      key: nameOfKey(key, keys),
    })),
  };
}

function said(text: string | null, words: string): { hasWords: boolean; hasMark: boolean } {
  return { hasWords: text?.includes(words) === true, hasMark: text?.includes(KEY_MARK) === true };
}

function runFacts(
  { runId, ended: { run } }: RunTraces,
  keys: Readonly<Record<string, string>>,
): Pick<JobFacts, 'report' | 'ended'> {
  if (run === null) {
    return { report: null, ended: null };
  }
  const reasons = run.report.reasons.map(({ of, errorClass, count, reason }) => ({
    of,
    errorClass: shown(errorClass, keys),
    count,
    ...said(reason, UNANSWERED_WORDS),
  }));
  return {
    report: { failed: run.report.failed, reasons },
    ended: { isThisRun: run.id === runId, state: run.state },
  };
}

function eventFacts(
  { runId, job, ended, events }: RunTraces,
  keys: Readonly<Record<string, string>>,
): Pick<JobFacts, 'holdEvent' | 'failures' | 'reportEvent'> {
  const frames = framesOf(events);
  const [hold] = payloadsOf(frames, 'role.hold');
  const [report] = payloadsOf(frames, 'run.report');
  const failures = payloadsOf(frames, 'job.failed').filter(({ payload }) => payload.id === job.id);
  return {
    holdEvent: hold === undefined ? null : { field: hold.payload.field, hasId: hold.hasId },
    failures: failures.map(({ payload: { code, isFinal }, hasId }) => ({
      code: shown(code, keys),
      isFinal,
      hasId,
    })),
    reportEvent:
      report === undefined
        ? null
        : {
            hasId: report.hasId,
            isThisRun: report.payload.runId === runId,
            isSnapshotReport: isDeepStrictEqual(report.payload.report, ended.run?.report),
          },
  };
}

/** The events of the stream's body, the pings left out; what follows its last blank line is cut. */
function framesOf(body: string): StreamEvent[] {
  const frames = body.split('\n\n').slice(0, -1);
  return frames
    .filter((frame) => !frame.includes(PING))
    .map((frame) => {
      const line = frame.split('\n').find((text) => text.startsWith(DATA)) ?? '';
      return streamEvent.parse(jsonOf(line.slice(DATA.length), 'an event'));
    });
}

/** The events of the type, each with its payload and whether it has the id of a stored one. */
function payloadsOf<T extends EventType>(
  frames: readonly StreamEvent[],
  type: T,
): { payload: EventPayload<T>; hasId: boolean }[] {
  return frames
    .filter((frame) => frame.type === type)
    .map(({ id, payload }) => ({
      payload: eventKinds[type].payload.parse(payload) as EventPayload<T>,
      hasId: id !== null,
    }));
}

const SAID = { hasWords: true, hasMark: true };
const KEPT = { errorDetail: SAID, response: SAID };

/** What the job's run leaves when nothing goes beside the plan. */
export const EXPECTED_FACTS: JobFacts = {
  troubles: [],
  hold: { reason: 'fatal_config', ...SAID },
  isAtWork: true,
  holdRowWasRead: true,
  calls: [
    { outcome: 'fatal_config', ...KEPT },
    { outcome: 'refusal', ...KEPT },
    { outcome: 'refusal', ...KEPT },
    { outcome: 'refusal', ...KEPT },
  ],
  job: { status: 'failed', errorClass: 'refusal', ...SAID },
  report: { failed: 1, reasons: [{ of: 'failed', errorClass: 'refusal', count: 1, ...SAID }] },
  ended: { isThisRun: true, state: 'ended' },
  holdEvent: { field: JOB_FIELD, hasId: true },
  // The first failure was thrown, so its class is the loop's own.
  failures: [
    { code: 'internal', isFinal: false, hasId: true },
    { code: 'refusal', isFinal: false, hasId: true },
    { code: 'refusal', isFinal: true, hasId: true },
  ],
  reportEvent: { hasId: true, isThisRun: true, isSnapshotReport: true },
  thrownLines: [SAID],
  chat: Array.from({ length: 4 }, () => ({
    header: 'authorization',
    wasEchoed: true,
    key: 'awkward',
  })),
};
