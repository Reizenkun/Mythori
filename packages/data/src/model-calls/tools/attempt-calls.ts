import type { ModelField } from '@mythori/shared/types/model-choices.ts';
import type { z } from 'zod';
import { reasonOf } from '../../errors/index.ts';
import { KeyUnreadableError } from '../../keys/index.ts';
import type { ResolvedModel } from '../../model-choices/index.ts';
import { generationOf, resolveModel } from '../../model-choices/index.ts';
import type { Classified, StructuredCallResult } from '../../model-layer/index.ts';
import { structuredCall, withoutKeyOf } from '../../model-layer/index.ts';
import type { Claimed } from '../../queue/index.ts';
import { answeredBetween, insertCall } from '../store/call-log.ts';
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
import type { ChangeEnd, HoldReason, Role } from '../types/role-holds.ts';
import type { HeldTrial, HoldCause, HoldEnd, RoleWaitSetup } from '../types/role-wait.ts';
import {
  callRow,
  DETAIL_MAX_CHARACTERS,
  detailWithWords,
  OUTCOME_ABORTED,
  OUTCOME_OK,
} from './call-row.ts';
import { createHoldChanges } from './hold-changes.ts';
import { ANSWER_CLASSES, FIRST_PAUSE_MS, holdReasonOf, leastPauseMs } from './hold-rule.ts';
import { loggedText } from './logged-text.ts';
import { enter, giveBack, hold, release } from './role-wait.ts';
import { createUsageSum, UNREADABLE_OUTCOMES } from './usage-sum.ts';

/** What the calls of one attempt share. */
interface Attempt {
  setup: ModelCallsSetup;
  wait: RoleWaitSetup;
  attemptId: string;
  jobId: number;
  workspaceId: string;
  /** The number of the attempt's last row, 0 before the first. */
  lastSeq: number;
  sum: ReturnType<typeof createUsageSum>;
  /** The model of each field the attempt has called, or the reading of it under way. */
  models: Map<ModelField, ModelReading>;
}

/** A reading of a field's model, under way or done. */
interface ModelReading {
  /** The count of saves of the field's settings it was made under. */
  generation: number;
  model: Promise<ResolvedModel | null>;
}

/** The role of one call, and what the call has of its hold. */
interface CalledRole {
  role: Role;
  /** The trial the call took; null when the role had no hold. */
  trial: HeldTrial | null;
  /** The count of saves of the field's settings, read before the model; 0 until it is read. */
  generation: number;
  /**
   * Whether the call has asked for its hold, the release of one or its trial's return, however that
   * write ends: `giveTrialBack` then does nothing. The trial of a hold that could not be written is
   * given back by `giveUnwrittenBack`.
   */
  isLastWriteAsked: boolean;
}

/** The field's model, or why its role has none to call. */
type ModelFound = { kind: 'model'; resolved: ResolvedModel } | { kind: 'none'; cause: HoldCause };

type FailedResult = Extract<StructuredCallResult<unknown>, { kind: 'failed' }>;

/** A call that was made, as its hold's step needs it. */
interface MadeCall<T> {
  /** The model, which holds the service's key. */
  model: unknown;
  /** The id of the call's row; null when the row could not be written. */
  rowId: number | null;
  end: End<T>;
}

/** A failure of the service, as the role's hold keeps it. */
interface ServiceFailure {
  classified: Classified;
  reason: HoldReason;
  detail: string | null;
}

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
 *
 * A role whose service fails waits: its hold is written, and a call that reads it before its time
 * has come is not made. A call that had read the role before the hold was written goes out all the
 * same. Once the time has come, one call tries the role, and an answer releases the hold. A save of
 * the role's settings removes the hold too, unless the field still has no model, and a call that
 * read them before the save writes none. A check of the role's service that passes also removes the
 * hold, but it counts as no save: a call under way when it passes may still write its hold.
 *
 * Such a failure costs its job nothing, but for one case: the service answered another job of the
 * role between this failure of the job and the one before it. Then it is the job's own, and the
 * hold is written all the same.
 */
export function createModelCalls(setup: ModelCallsSetup): ModelCalls {
  // One for all the attempts: the changes of a role keep their order whichever attempt asks them.
  const wait: RoleWaitSetup = {
    db: setup.db,
    changes: createHoldChanges({ hub: setup.hub, onFault: setup.onFault }),
    clock: setup.now ?? Date.now,
    onFault: (fault) => tell(setup.onFault, fault),
  };
  return { ofAttempt: (claimed) => callsOf(setup, wait, claimed) };
}

function callsOf(setup: ModelCallsSetup, wait: RoleWaitSetup, claimed: Claimed): AttemptCalls {
  const attempt: Attempt = {
    setup,
    wait,
    attemptId: claimed.attemptId,
    jobId: claimed.job.id,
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
  const role: Role = { workspaceId: attempt.workspaceId, field: request.field };
  const entry = await enter(attempt.wait, role);
  if (entry.kind === 'waits') {
    // The caller may have stopped while the hold was read: then it is told of its stop.
    return isStopped(request.signal) ? { kind: 'aborted' } : entry;
  }
  const called: CalledRole = { role, trial: entry.trial, generation: 0, isLastWriteAsked: false };
  // Nothing waits between the trial and this guard: a trial nobody ends is kept, and its role
  // waits for as long as the program runs, with no call trying it.
  try {
    return await callOfRole(attempt, request, called);
  } catch (error) {
    await giveTrialBack(attempt.wait, called);
    throw error;
  } finally {
    called.trial?.stop();
  }
}

async function callOfRole<S extends z.ZodType>(
  attempt: Attempt,
  request: RoleCall<S>,
  called: CalledRole,
): Promise<RoleCallResult<z.infer<S>>> {
  // Before the model: a call that reads old settings then has an old count, and its hold is
  // refused. The other order would pair old settings with the count of the new ones.
  called.generation = await generationOf(attempt.setup.db, attempt.workspaceId, request.field);
  const found = await modelFound(attempt, request.field, called.generation);
  // Before the hold of a role with no model too: a call its caller stopped writes none.
  if (isStopped(request.signal)) {
    await giveTrialBack(attempt.wait, called);
    return { kind: 'aborted' };
  }
  if (found.kind === 'none') {
    return await waitWithoutModel(attempt.wait, called, found.cause);
  }
  const { resolved } = found;
  const result = await callOf(attempt, request, resolved);
  const end = endOf(request, result);
  // Nothing waits between the number and the row made with it: calls that end at once would
  // take the same number.
  attempt.lastSeq += 1;
  const facts: CallFacts = {
    attemptId: attempt.attemptId,
    seq: attempt.lastSeq,
    field: request.field,
    generation: called.generation,
    model: resolved,
    usage: result.usage,
    ...end.facts,
  };
  const record = callRow(facts);
  attempt.sum.add(facts);
  const rowId = await store(attempt.setup, resolved.model, record);
  const callerResult = await resultByHold(attempt, called, { model: resolved.model, rowId, end });
  if (end.thrown !== undefined) {
    throw end.thrown.error;
  }
  return callerResult;
}

/** Any refusal of the reading but an unreadable key is thrown on. */
async function modelFound(
  attempt: Attempt,
  field: ModelField,
  generation: number,
): Promise<ModelFound> {
  const known = { leastPauseMs: FIRST_PAUSE_MS, generation };
  try {
    const resolved = await modelOf(attempt, field, generation);
    if (resolved !== null) {
      return { kind: 'model', resolved };
    }
    return { kind: 'none', cause: { reason: 'no_model', detail: null, ...known } };
  } catch (error) {
    if (!(error instanceof KeyUnreadableError)) {
      throw error;
    }
    return { kind: 'none', cause: { reason: 'key_unreadable', detail: error.reason, ...known } };
  }
}

/**
 * Writes the hold of a role with no model to call. One that could not be written is thrown, the
 * call's trial given back: nothing else would show why the role's work stands.
 */
async function waitWithoutModel(
  wait: RoleWaitSetup,
  called: CalledRole,
  cause: HoldCause,
): Promise<RoleCallResult<never>> {
  const end = await writeHold(wait, called, cause);
  if (end.kind === 'not_written') {
    await giveUnwrittenBack(wait, called);
    throw end.error;
  }
  return { kind: 'waits', reason: cause.reason };
}

/**
 * The hold's step of a call that was made, by how it ended: a stop gives the trial back, a failure
 * of the service writes the hold, an answer releases it. Gives the caller's result, which stands
 * when the step could not be written: the call was paid.
 */
async function resultByHold<T>(
  attempt: Attempt,
  called: CalledRole,
  { model, rowId, end: { facts, result } }: MadeCall<T>,
): Promise<RoleCallResult<T>> {
  const { wait } = attempt;
  if (result.kind === 'aborted') {
    await giveTrialBack(wait, called);
    return result;
  }
  const classified = result.kind === 'failed' ? result.classified : null;
  const reason = classified === null ? null : holdReasonOf(classified.errorClass);
  if (classified === null || reason === null) {
    const end = await releaseByTrial(wait, called);
    tellNotWritten(wait, `the release of the hold of ${called.role.field}`, end);
    return result;
  }
  const words = detailWithWords(classified.detail, facts.errorBody);
  // Cut first and cleaned after: the cut bounds the time of the cleaning.
  const cut = words === undefined ? null : loggedText(words, DETAIL_MAX_CHARACTERS);
  const failure = { classified, reason, detail: keyFree(model, cut) };
  return await resultOfFailure(attempt, called, rowId, failure);
}

/**
 * Writes the hold after a failure of the service, whatever the log says of it. The failure is the
 * job's own when the log proves it and the hold's write ended: that write first looked whether the
 * field's settings were saved meanwhile, and a proof under other settings is none. Otherwise the
 * role waits, and the job pays nothing.
 */
async function resultOfFailure(
  attempt: Attempt,
  called: CalledRole,
  rowId: number | null,
  { classified, reason, detail }: ServiceFailure,
): Promise<RoleCallResult<never>> {
  const { wait, jobId } = attempt;
  const { generation } = called;
  const cause = { reason, detail, leastPauseMs: leastPauseMs(classified), generation, jobId };
  const isProven = await isProvenOwn(attempt, called, rowId);
  const end = await writeHold(wait, called, cause);
  tellNotWritten(wait, `the hold of ${called.role.field}`, end);
  if (end.kind === 'not_written') {
    await giveUnwrittenBack(wait, called);
  }
  if (!isProven || end.kind !== 'done') {
    return { kind: 'waits', reason };
  }
  const isTold = detail !== null && detail.trim() !== '';
  return { kind: 'failed', classified, ...(isTold && { reason: detail }) };
}

/**
 * Whether the log proves the failure the job's own. A call with no row proves nothing, and a proof
 * that could not be read is none: it is told, and the job is not charged for it.
 */
async function isProvenOwn(
  attempt: Attempt,
  called: CalledRole,
  rowId: number | null,
): Promise<boolean> {
  if (rowId === null) {
    return false;
  }
  const { setup, jobId } = attempt;
  const { role, generation } = called;
  try {
    return await answeredBetween(setup.db, { ...role, jobId, generation, callId: rowId });
  } catch (error) {
    const what = `the proof of the failure of job ${jobId} on ${role.field}`;
    const message = `${what} could not be read: ${reasonOf(error)}`;
    tell(setup.onFault, { message, cause: error });
    return false;
  }
}

function writeHold(wait: RoleWaitSetup, called: CalledRole, cause: HoldCause): Promise<HoldEnd> {
  called.isLastWriteAsked = true;
  return hold(wait, called.role, called.trial, cause);
}

/** A call that took no trial releases nothing: a hold that stands now is another call's. */
async function releaseByTrial(wait: RoleWaitSetup, called: CalledRole): Promise<ChangeEnd> {
  if (called.trial === null) {
    return { kind: 'done' };
  }
  called.isLastWriteAsked = true;
  return await release(wait, called.role, called.trial);
}

/** Lets the next call try the role at once, when this one took the trial and has not ended it. */
async function giveTrialBack(wait: RoleWaitSetup, called: CalledRole): Promise<void> {
  if (called.trial === null || called.isLastWriteAsked) {
    return;
  }
  called.isLastWriteAsked = true;
  await giveBack(wait, called.role, called.trial);
}

/** Gives back the trial, when the call has one, after its hold could not be written. */
async function giveUnwrittenBack(wait: RoleWaitSetup, called: CalledRole): Promise<void> {
  if (called.trial !== null) {
    // Such a write may have reached the database all the same. The return names the trial's
    // time, so it leaves a new hold as it is.
    await giveBack(wait, called.role, called.trial);
  }
}

function tellNotWritten(wait: RoleWaitSetup, what: string, end: HoldEnd): void {
  if (end.kind === 'not_written') {
    wait.onFault({
      message: `${what} could not be written: ${reasonOf(end.error)}`,
      cause: end.error,
    });
  }
}

function isStopped(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * The field's model, the same one for every call of the attempt: a tier or an effort the service
 * refused is remembered on the model. A field with no model, or whose model could not be read, is
 * read again by the next call. After a save of the field's settings it is read again.
 */
async function modelOf(
  attempt: Attempt,
  field: ModelField,
  generation: number,
): Promise<ResolvedModel | null> {
  const { setup, workspaceId, models } = attempt;
  const earlier = models.get(field);
  const kept: ModelReading =
    earlier?.generation === generation
      ? earlier
      : { generation, model: resolveModel(setup.db, setup.masterKey, workspaceId, field) };
  models.set(field, kept);
  let resolved: ResolvedModel | null = null;
  try {
    resolved = await kept.model;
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
  const told = result.leftOut === undefined ? {} : { leftOut: result.leftOut };
  if (result.kind === 'ok') {
    return {
      facts: { outcome: OUTCOME_OK, isRepaired: false },
      result: { kind: 'ok', data: result.data, isRepaired: false, ...told },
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
      result: { kind: 'ok', data: reading.data, isRepaired: true, ...told },
    };
  }
  const { classified, raw, errorBody } = result;
  return {
    facts: { outcome, detail: classified.detail, raw, errorBody },
    result: { kind: 'failed', classified, ...told },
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

/**
 * Writes the call's row, its texts without the service's key, and gives its id. A row that could
 * not be written is a fault, and null is given.
 */
async function store(
  setup: ModelCallsSetup,
  model: unknown,
  record: CallRecord,
): Promise<number | null> {
  // The record's texts are cut already, so the time of the cleaning has a bound.
  const cleaned: CallRecord = {
    ...record,
    response: keyFree(model, record.response),
    errorDetail: keyFree(model, record.errorDetail),
  };
  try {
    return await insertCall(setup.db, cleaned);
  } catch (error) {
    const reason = reasonOf(error);
    tell(setup.onFault, {
      message: `a model call was made, and its record could not be written: ${reason}`,
      cause: error,
    });
    return null;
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
