import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { z } from 'zod';
import { reasonOf } from '../../errors/index.ts';
import type { ResolvedModel } from '../../model-choices/index.ts';
import { resolveModel } from '../../model-choices/index.ts';
import type { ErrorClass, StructuredCallResult } from '../../model-layer/index.ts';
import { structuredCall, withoutKeyOf } from '../../model-layer/index.ts';
import type { Claimed } from '../../queue/index.ts';
import { insertCall } from '../store/call-log.ts';
import type {
  AttemptCalls,
  CallFacts,
  CallFault,
  CallOutcome,
  CallRecord,
  ModelCalls,
  ModelCallsSetup,
  RoleCall,
  RoleCallResult,
} from '../types/model-calls.ts';
import { callRow, OUTCOME_ABORTED, OUTCOME_OK } from './call-row.ts';
import { createUsageSum, UNREADABLE_OUTCOMES } from './usage-sum.ts';

/** The classes of a failure in which the service answered. The others are the service's own failure. */
const ANSWER_CLASSES: readonly ErrorClass[] = [
  'refusal',
  'truncated',
  'invalid_json',
  'schema_violation',
  'validation',
];

/** What the calls of one attempt share. */
interface Attempt {
  setup: ModelCallsSetup;
  attemptId: string;
  workspaceId: string;
  /** The number of the attempt's last row, 0 before the first. */
  lastSeq: number;
  sum: ReturnType<typeof createUsageSum>;
  /** The model of each field the attempt has called, or the reading of it under way. */
  models: Map<ModelField, Promise<ResolvedModel | null>>;
}

type FailedResult = Extract<StructuredCallResult<unknown>, { kind: 'failed' }>;

/** What the caller's reading of lines gave. */
type Reading<T> = { kind: 'none' } | { kind: 'read'; data: T } | { kind: 'thrown'; error: unknown };

/** The facts of a row that say how its call ended. */
type EndFacts = Pick<CallFacts, 'raw' | 'errorBody' | 'detail'> &
  (
    | { outcome: typeof OUTCOME_OK; isRepaired: boolean }
    | { outcome: Exclude<CallOutcome, typeof OUTCOME_OK> }
  );

/** How a call ended: for its row, and for its caller. */
interface End<T> {
  facts: EndFacts;
  result: RoleCallResult<T>;
  /** What the reading of lines threw: thrown on once the row is written. */
  thrown?: { error: unknown };
}

/**
 * The one point through which a job calls a model field. Every call that was made leaves a row in
 * the log, with what it spent and how it ended; a row the database refused is told to the sink,
 * and the call's result stands. An attempt has one point: a second one would number its calls
 * from 1 again, and the log would refuse its rows.
 */
export function createModelCalls(setup: ModelCallsSetup): ModelCalls {
  return { ofAttempt: (claimed) => callsOf(setup, claimed) };
}

function callsOf(setup: ModelCallsSetup, claimed: Claimed): AttemptCalls {
  const attempt: Attempt = {
    setup,
    attemptId: claimed.attemptId,
    workspaceId: claimed.job.workspaceId,
    lastSeq: 0,
    sum: createUsageSum(),
    models: new Map(),
  };
  return {
    // Copied before any wait: a caller that changes its request meanwhile changes no call.
    call: (request) => loggedCall(attempt, { ...request }),
    usage: () => attempt.sum.total(),
  };
}

async function loggedCall<S extends z.ZodType>(
  attempt: Attempt,
  request: RoleCall<S>,
): Promise<RoleCallResult<z.infer<S>>> {
  if (isStopped(request.signal)) {
    return { kind: 'aborted' };
  }
  const resolved = await modelOf(attempt, request.field);
  if (resolved === null) {
    return { kind: 'unset' };
  }
  if (isStopped(request.signal)) {
    return { kind: 'aborted' };
  }
  const result = await callOf(attempt, request, resolved);
  const end = endOf(request, result);
  // Nothing waits between the number and the row made with it: calls that end at once would
  // take the same number.
  attempt.lastSeq += 1;
  const facts: CallFacts = {
    attemptId: attempt.attemptId,
    seq: attempt.lastSeq,
    field: request.field,
    model: resolved,
    usage: result.usage,
    ...end.facts,
  };
  const record = callRow(facts);
  attempt.sum.add(facts);
  await store(attempt.setup, resolved.model, record);
  if (end.thrown !== undefined) {
    throw end.thrown.error;
  }
  return end.result;
}

function isStopped(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * The field's model, the same one for every call of the attempt: a tier or an effort the service
 * refused is remembered on the model. A field with no model, or whose model could not be read, is
 * read again by the next call.
 */
async function modelOf(attempt: Attempt, field: ModelField): Promise<ResolvedModel | null> {
  const { setup, workspaceId, models } = attempt;
  const kept = models.get(field) ?? resolveModel(setup.db, setup.masterKey, workspaceId, field);
  models.set(field, kept);
  let resolved: ResolvedModel | null = null;
  try {
    resolved = await kept;
    return resolved;
  } finally {
    // Another call may have dropped this reading already and begun one of its own.
    if (resolved === null && models.get(field) === kept) {
      models.delete(field);
    }
  }
}

/** The call of the field's model. A setting of the field's choice goes before the request's. */
function callOf<S extends z.ZodType>(
  attempt: Attempt,
  request: RoleCall<S>,
  resolved: ResolvedModel,
): Promise<StructuredCallResult<z.infer<S>>> {
  const call = attempt.setup.call ?? structuredCall;
  return call({
    model: resolved.model,
    structured: resolved.structured,
    providerOptions: resolved.providerOptions,
    // Null is a setting too: none is sent.
    temperature: resolved.temperature === undefined ? request.temperature : resolved.temperature,
    maxOutputTokens: resolved.maxOutputTokens ?? request.maxOutputTokens,
    system: request.system,
    user: request.user,
    schema: request.schema,
    shown: request.shown,
    timeoutMs: request.timeoutMs,
    signal: request.signal,
  });
}

function endOf<S extends z.ZodType>(
  request: RoleCall<S>,
  result: StructuredCallResult<z.infer<S>>,
): End<z.infer<S>> {
  if (result.kind === 'ok') {
    return {
      facts: { outcome: OUTCOME_OK, isRepaired: false },
      result: { kind: 'ok', data: result.data, isRepaired: false },
    };
  }
  const outcome = failureOutcome(result, request.signal);
  if (outcome === OUTCOME_ABORTED) {
    return { facts: { outcome }, result: { kind: 'aborted' } };
  }
  const reading = linesOf(request, result);
  if (reading.kind === 'read') {
    return {
      facts: { outcome: OUTCOME_OK, isRepaired: true, raw: result.raw },
      result: { kind: 'ok', data: reading.data, isRepaired: true },
    };
  }
  const { classified, raw, errorBody } = result;
  return {
    facts: { outcome, detail: classified.detail, raw, errorBody },
    result: { kind: 'failed', classified },
    ...(reading.kind === 'thrown' && { thrown: { error: reading.error } }),
  };
}

/**
 * The class a call failed with, or that its caller stopped it. A failure with no word of the
 * service is the stop's once the caller has stopped; an answer that came is what it is, whoever
 * stopped meanwhile. Text that came before the stop does not make an answer.
 */
function failureOutcome(
  result: FailedResult,
  signal: AbortSignal | undefined,
): Exclude<CallOutcome, typeof OUTCOME_OK> {
  const { errorClass } = result.classified;
  const isAnswered = ANSWER_CLASSES.includes(errorClass) || result.errorBody !== undefined;
  return isStopped(signal) && !isAnswered ? OUTCOME_ABORTED : errorClass;
}

/** Hands the text of an answer that could not be read as asked to the caller's reading of lines. */
function linesOf<S extends z.ZodType>(
  request: RoleCall<S>,
  result: FailedResult,
): Reading<z.infer<S>> {
  const isUnreadable = UNREADABLE_OUTCOMES.includes(result.classified.errorClass);
  if (!isUnreadable || result.raw === undefined || request.readLines === undefined) {
    return { kind: 'none' };
  }
  try {
    const data = request.readLines(result.raw);
    return data === null ? { kind: 'none' } : { kind: 'read', data };
  } catch (error) {
    return { kind: 'thrown', error };
  }
}

/** Writes the call's row, its texts without the service's key. A row that could not be written is a fault. */
async function store(setup: ModelCallsSetup, model: unknown, record: CallRecord): Promise<void> {
  // The record's texts are cut already, so the time of the cleaning has a bound.
  const cleaned: CallRecord = {
    ...record,
    response: keyFree(model, record.response),
    errorDetail: keyFree(model, record.errorDetail),
  };
  try {
    await insertCall(setup.db, cleaned);
  } catch (error) {
    const reason = reasonOf(error);
    tell(setup.onFault, {
      message: `a model call was made, and its record could not be written: ${reason}`,
      cause: error,
    });
  }
}

function keyFree(model: unknown, text: string | null): string | null {
  return text === null ? null : withoutKeyOf(model, text);
}

/** Tells the sink. One that throws, or gives a promise that rejects, takes nothing from the call. */
function tell(onFault: ModelCallsSetup['onFault'], fault: CallFault): void {
  try {
    const returned: unknown = onFault(fault);
    Promise.resolve(returned).catch(() => {});
  } catch {
    // There is no other place to tell the fault.
  }
}
