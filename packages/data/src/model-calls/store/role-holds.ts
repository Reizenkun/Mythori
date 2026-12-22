import { and, asc, eq, isNull, lte, ne, or, type SQL, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../database/index.ts';
import { roleHolds } from '../../database/index.ts';
import { generationHeld } from '../../model-choices/index.ts';
import type { RoleWait } from '../../queue/index.ts';
import { DETAIL_MAX_CHARACTERS } from '../tools/call-row.ts';
import { isStanding, LONGEST_PAUSE_MS } from '../tools/hold-rule.ts';
import { loggedText } from '../tools/logged-text.ts';
import type {
  NewHold,
  Release,
  Role,
  RoleHold,
  Trial,
  TrialExtension,
  TrialReturn,
} from '../types/role-holds.ts';

/**
 * How long a write of a hold waits for a lock of the role's row, which another transaction holds,
 * before it gives up with PostgreSQL's error 55P03. The limit holds for each lock the write waits
 * for: behind several holders it can wait longer than this in all. Without a limit, a transaction
 * that holds the row and never ends would hold the job that made the call for ever, with nothing
 * on the screen.
 */
export const HOLD_LOCK_WAIT_LIMIT_MS = 5_000;

/** The role's hold; null when it has none. */
export async function holdOf(db: Database | Transaction, role: Role): Promise<RoleHold | null> {
  const [hold] = await db.select().from(roleHolds).where(isOf(role));
  return hold ?? null;
}

/** The holds of the workspace's roles as the queue's loop needs them at that time, by field. */
export async function roleWaits(
  db: Database | Transaction,
  workspaceId: string,
  now: Date,
): Promise<RoleWait[]> {
  // Read again after the query's wait, when the caller has gone on: the time is copied.
  const at = new Date(now);
  const { field, retryAt, failedJobIds } = roleHolds;
  const holds = await db
    .select({ field, retryAt, failedJobIds })
    .from(roleHolds)
    .where(eq(roleHolds.workspaceId, workspaceId))
    .orderBy(asc(field));
  return holds.map((hold) => ({
    field: hold.field,
    isWaiting: isStanding(hold, at),
    failedJobIds: hold.failedJobIds,
  }));
}

/**
 * Takes the trial of a due hold for the time given: until the trial's end, which the call that
 * holds it can move on, no other call takes one. Gives that end, by which this call later releases
 * the hold, renews it or gives the trial back. Null when the role has no hold that is due. Throws a
 * TypeError for a length that makes no time, and what the database refuses, its code on the error's
 * cause.
 */
export async function takeTrial(db: Database, trial: Trial): Promise<Date | null> {
  // Copied before any wait, as in every write here: a caller that changes what it gave, or a
  // time in it, meanwhile changes no row.
  const ofRole = isOf(trial);
  const now = new Date(trial.now);
  const trialAt = trialEnd(now, trial.forMs);
  return await withLockLimit(db, async (transaction) => {
    const [taken] = await transaction
      .update(roleHolds)
      .set({ since: startOf(now, isStale(now)), retryAt: trialAt })
      .where(and(ofRole, isDue(now)))
      .returning({ retryAt: roleHolds.retryAt });
    return taken?.retryAt ?? null;
  });
}

/**
 * Moves the end of a trial on when the hold still carries the trial's time, and never back: a
 * clock set back leaves the end where it was. Gives the end the hold carries now, by which the
 * call goes on; null when the hold has moved on or is gone. Throws a TypeError for a length that
 * makes no time, and what the database refuses, its code on the error's cause.
 */
export async function extendTrial(db: Database, extension: TrialExtension): Promise<Date | null> {
  const ofRole = isOf(extension);
  const now = new Date(extension.now);
  const trialAt = new Date(extension.trialAt);
  const end = trialEnd(now, extension.forMs);
  return await withLockLimit(db, async (transaction) => {
    const [extended] = await transaction
      .update(roleHolds)
      .set({ retryAt: sql`greatest(${roleHolds.retryAt}, ${end}::timestamptz)` })
      .where(and(ofRole, eq(roleHolds.retryAt, trialAt)))
      .returning({ retryAt: roleHolds.retryAt });
    return extended?.retryAt ?? null;
  });
}

/**
 * Makes the hold due at once when it still carries the trial's time; false when it has moved on
 * or is gone. Throws a RangeError for a time that is no valid date, and what the database refuses,
 * its code on the error's cause.
 */
export async function returnTrial(db: Database, back: TrialReturn): Promise<boolean> {
  const { workspaceId, field } = back;
  const given = {
    workspaceId,
    field,
    now: new Date(back.now),
    trialAt: new Date(back.trialAt),
  };
  return await withLockLimit(db, (transaction) => makeDue(transaction, given));
}

/**
 * Writes the hold of a failed call: a new one, or a renewal of one that is due or whose trial the
 * call took. A hold that stands otherwise is left, but for its list of jobs, and null is given. A
 * hold of settings that were saved since the call read them is not written, nor is any list:
 * 'saved_since' is given, and the call's trial is given back. Throws what the database refuses, its
 * code on the error's cause.
 *
 * The hold lists the jobs whose calls failed while it stands, the call's own added. A job already
 * listed that fails by the hold's trial begins the list anew: every job of the role has had its
 * turn. A hold written for no job lists none.
 */
export async function placeHold(
  db: Database,
  hold: NewHold,
): Promise<RoleHold | 'saved_since' | null> {
  const { workspaceId, field, reason, leastPauseMs, generation, jobId } = hold;
  const detail = hold.detail === null ? null : loggedText(hold.detail, DETAIL_MAX_CHARACTERS);
  const now = new Date(hold.now);
  const retryAt = new Date(now.getTime() + leastPauseMs);
  const trialAt = hold.trialAt === undefined ? undefined : new Date(hold.trialAt);
  const isOwnTrial = trialAt === undefined ? undefined : eq(roleHolds.retryAt, trialAt);
  const isFresh = sql`(${ne(roleHolds.reason, reason)} or ${isStale(now)})`;
  return await withLockLimit(db, async (transaction) => {
    if ((await generationHeld(transaction, workspaceId, field)) !== generation) {
      if (trialAt !== undefined) {
        await makeDue(transaction, { workspaceId, field, now, trialAt });
      }
      return 'saved_since';
    }
    const failedJobIds = jobId === undefined ? [] : [jobId];
    const [placed] = await transaction
      .insert(roleHolds)
      .values({ workspaceId, field, reason, detail, since: now, retryAt, failedJobIds })
      .onConflictDoUpdate({
        target: [roleHolds.workspaceId, roleHolds.field],
        set: {
          reason,
          detail,
          failedJobIds: listAfter(jobId),
          ...movedOn(now, isFresh, leastPauseMs),
        },
        setWhere: or(isDue(now), isOwnTrial),
      })
      .returning();
    if (placed === undefined && jobId !== undefined) {
      await listJob(transaction, { workspaceId, field }, jobId);
    }
    return placed ?? null;
  });
}

/**
 * Removes the hold whose trial the call took; false when the hold has been renewed since or is
 * gone. Throws what the database refuses, its code on the error's cause.
 */
export async function releaseHold(db: Database, release: Release): Promise<boolean> {
  const ofRole = isOf(release);
  const trialAt = new Date(release.trialAt);
  return await withLockLimit(db, async (transaction) => {
    const released = await transaction
      .delete(roleHolds)
      .where(and(ofRole, eq(roleHolds.retryAt, trialAt)))
      .returning({ field: roleHolds.field });
    return released.length === 1;
  });
}

/** Runs the write in a transaction that waits HOLD_LOCK_WAIT_LIMIT_MS for each lock in its way. */
async function withLockLimit<T>(
  db: Database,
  write: (transaction: Transaction) => Promise<T>,
): Promise<T> {
  return await db.transaction(async (transaction) => {
    // The command refuses a bound parameter: its text is built from the constant alone.
    await transaction.execute(sql.raw(`set local lock_timeout = ${HOLD_LOCK_WAIT_LIMIT_MS}`));
    return await write(transaction);
  });
}

/** Adds the job to the list of a hold that stands and is left; a job listed already is not added. */
async function listJob(transaction: Transaction, role: Role, jobId: number): Promise<void> {
  const { failedJobIds } = roleHolds;
  await transaction
    .update(roleHolds)
    .set({ failedJobIds: sql`array_append(${failedJobIds}, ${jobId}::bigint)` })
    .where(and(isOf(role), sql`not (${jobId}::bigint = any(${failedJobIds}))`));
}

/** The list of a hold written over by the failure of the job, or of none. */
function listAfter(jobId: number | undefined): SQL {
  if (jobId === undefined) {
    return sql`'{}'::bigint[]`;
  }
  const { failedJobIds } = roleHolds;
  const id = sql`${jobId}::bigint`;
  return sql`case when ${id} = any(${failedJobIds}) then array[${id}] else array_append(${failedJobIds}, ${id}) end`;
}

/** Makes the hold due now when it still carries the trial's time; false when it does not. */
async function makeDue(transaction: Transaction, back: TrialReturn): Promise<boolean> {
  const returned = await transaction
    .update(roleHolds)
    .set({ retryAt: back.now })
    .where(and(isOf(back), eq(roleHolds.retryAt, back.trialAt)))
    .returning({ field: roleHolds.field });
  return returned.length === 1;
}

function isOf(role: Role): SQL | undefined {
  return and(eq(roleHolds.workspaceId, role.workspaceId), eq(roleHolds.field, role.field));
}

/** When a trial that begins now and may last so long ends, in whole milliseconds. */
function trialEnd(now: Date, forMs: number): Date {
  if (!Number.isFinite(forMs) || forMs <= 0) {
    throw new TypeError(`a trial lasts a finite number of milliseconds over 0, not ${forMs}`);
  }
  const end = new Date(now.getTime() + Math.ceil(forMs));
  if (Number.isNaN(end.getTime())) {
    throw new TypeError(`a trial of ${forMs} ms from the time given ends at no valid date`);
  }
  return end;
}

/** Whether the role may be tried at that time. */
function isDue(now: Date): SQL | undefined {
  return or(isNull(roleHolds.retryAt), lte(roleHolds.retryAt, now));
}

/**
 * Whether the hold has been due for longer than the longest pause, with no call of the role since:
 * its age says nothing of how long the trouble of now has lasted.
 */
function isStale(now: Date): SQL {
  const dueFor = sql`${now}::timestamptz - ${roleHolds.retryAt}`;
  return sql`(${roleHolds.retryAt} is null or ${dueFor} > ${milliseconds(LONGEST_PAUSE_MS)})`;
}

/** The start of a hold written again: now for a fresh one, else the one it has. */
function startOf(now: Date, isFresh: SQL): SQL {
  return sql`case when ${isFresh} then ${now}::timestamptz else ${roleHolds.since} end`;
}

/**
 * The columns of time of a hold written again. A fresh one starts now and waits the least pause;
 * another keeps its start and waits as long as it has lasted, between the least and the longest
 * pause, so the pauses grow while the trouble lasts.
 */
function movedOn(now: Date, isFresh: SQL, leastPauseMs: number): { since: SQL; retryAt: SQL } {
  const at = sql`${now}::timestamptz`;
  const least = sql`${leastPauseMs}::double precision`;
  const longest = sql`${LONGEST_PAUSE_MS}::double precision`;
  const ageMs = sql`round(extract(epoch from (${at} - ${roleHolds.since})) * 1000)`;
  const agedMs = sql`least(${longest}, greatest(${least}, ${ageMs}))`;
  const pauseMs = sql`case when ${isFresh} then ${least} else ${agedMs} end`;
  return {
    since: startOf(now, isFresh),
    retryAt: sql`${at} + (${pauseMs}) * interval '1 millisecond'`,
  };
}

function milliseconds(ms: number): SQL {
  return sql`${ms}::double precision * interval '1 millisecond'`;
}
