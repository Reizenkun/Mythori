import { reasonOf } from '@mythori/data/errors/index.ts';
import type { FolderProblem, FolderVerdict } from '@mythori/machine/src/data-folder/index.ts';
import { defaultDataFolder } from '@mythori/machine/src/data-folder/index.ts';
import type { LocationAnswer } from '@mythori/shared/types/location.ts';
import type { OpenData } from '../../types/open-data.ts';
import type { ChooseOutcome, LocalData, LocalDataSetup } from '../types/location.ts';

/** How long the record of the chosen folder may take to be read or written. */
export const RECORD_LIMIT_MS = 5_000;
/** How long the look at the recorded folder may take at the start. */
export const LOOK_LIMIT_MS = 10_000;
/** How long the check of a chosen folder may take: it makes the folder and a file in it. */
export const CHECK_LIMIT_MS = 20_000;

const MS_PER_SECOND = 1000;
const CLOSED = 'the database is closed';
const NOT_ASKED: ChooseOutcome = { kind: 'not_asked' };

// A call into the file system as it ended, or `silent` when it gave no answer within its limit,
// with the promise of its end: such a call cannot be stopped, only no longer waited for.
type Rejected = { kind: 'rejected'; error: unknown };
type Silent<T> = { kind: 'silent'; ended: Promise<Ended<T>> };
type Ended<T> = { kind: 'answered'; value: T } | Rejected;
type Timed<T> = Ended<T> | Silent<T>;

// What the start finds at the recorded folder.
type RecordedFolder = { kind: 'folder' } | { kind: 'absent' } | { kind: 'failed'; reason: string };

// A call of a choice that was given up on, by the folder it was called with: the text typed for a
// check, the folder the check gave for a write.
type Unended = { step: 'check' | 'record'; folder: string };

interface Holder {
  // A copy, taken before the first wait: the caller's setup may change while the disk is read.
  setup: LocalDataSetup;
  suggested: string;
  answer: LocationAnswer;
  /** Set only while the state is ready and close() is not asked. */
  database: OpenData | null;
  /** The latest opening, with the database it got, or null when it did not open. */
  opening: Promise<OpenData | null> | null;
  /** Set by the first close(): nothing is chosen or shown as ready after it. */
  closing: Promise<void> | null;
  /** The choice in flight, from its first look until it returns; it never rejects. */
  choosing: Promise<void> | null;
  /** A call given up on that still runs: a new choice is refused until it ends. */
  unended: Unended | null;
}

/**
 * Reads the record of the chosen data folder and, when its folder stands, begins to open the
 * database there without waiting for it. Never rejects: what it could not read becomes the
 * state, with its reason. Each way it ends writes one journal line.
 */
export async function startLocalData(setup: LocalDataSetup): Promise<LocalData> {
  const holder = newHolder(setup);
  await start(holder);
  return {
    location: () => holder.answer,
    database: () => holder.database,
    choose: (folder) => choose(holder, folder),
    stopLoop: () => holder.database?.stopLoop() ?? Promise.resolve(),
    close: () => close(holder),
  };
}

function newHolder(setup: LocalDataSetup): Holder {
  const { serviceFolder, programFolder, journal, open } = setup;
  const suggested = defaultDataFolder(programFolder);
  return {
    setup: { serviceFolder, programFolder, journal, open, folders: { ...setup.folders } },
    suggested,
    answer: { state: 'needed', suggested, earlier: null },
    database: null,
    opening: null,
    closing: null,
    choosing: null,
    unended: null,
  };
}

async function start(holder: Holder): Promise<void> {
  const { setup, suggested } = holder;
  const { readRecord } = setup.folders;
  const read = await within(() => readRecord(setup.serviceFolder), RECORD_LIMIT_MS);
  if (read.kind !== 'answered') {
    unreadableRecord(holder, missReason(read, RECORD_LIMIT_MS));
    return;
  }
  const record = read.value;
  if (record.kind === 'none') {
    setup.journal('backend: no data folder is chosen yet\n');
    holder.answer = { state: 'needed', suggested, earlier: null };
    return;
  }
  if (record.kind === 'unreadable') {
    unreadableRecord(holder, record.reason);
    return;
  }
  await startFromRecord(holder, record.folder);
}

function unreadableRecord(holder: Holder, reason: string): void {
  holder.setup.journal(`backend: the record of the data folder cannot be read: ${reason}\n`);
  const earlier = { problem: 'record_unreadable', reason } as const;
  holder.answer = { state: 'needed', suggested: holder.suggested, earlier };
}

async function startFromRecord(holder: Holder, folder: string): Promise<void> {
  const { journal } = holder.setup;
  const recorded = await lookAtRecorded(holder, folder);
  if (recorded.kind === 'folder') {
    beginOpening(holder, folder);
    return;
  }
  if (recorded.kind === 'absent') {
    journal(`backend: the recorded data folder is missing: ${folder}\n`);
    const earlier = { problem: 'folder_missing', folder } as const;
    holder.answer = { state: 'needed', suggested: holder.suggested, earlier };
    return;
  }
  journal(`backend: the database in ${folder} is not opened: ${recorded.reason}\n`);
  holder.answer = { state: 'failed', folder, reason: recorded.reason };
}

async function lookAtRecorded(holder: Holder, folder: string): Promise<RecordedFolder> {
  const { lookAtFolder } = holder.setup.folders;
  const look = await within(() => lookAtFolder(folder), LOOK_LIMIT_MS);
  if (look.kind === 'silent') {
    const reason = `the data folder gave no answer within ${seconds(LOOK_LIMIT_MS)} s`;
    return { kind: 'failed', reason };
  }
  if (look.kind === 'rejected') {
    return notLookedAt(reasonOf(look.error));
  }
  const found = look.value;
  return found.kind === 'unread' ? notLookedAt(found.cause) : { kind: found.kind };
}

function notLookedAt(cause: string): RecordedFolder {
  return { kind: 'failed', reason: `the data folder could not be looked at: ${cause}` };
}

/**
 * Checks the folder, records it and begins to open its database. Asked only while no database
 * opens or runs, no other choice is under way and close() is not asked. After each wait the
 * choice passes, a check that accepted and a write that answered, close() is looked at again,
 * and once it is asked the choice goes no further; a refusal or a failed write is answered as it
 * is. Each answer but `not_asked` is told in the journal, and so is a record written while
 * close() was asked.
 */
async function choose(holder: Holder, folder: string): Promise<ChooseOutcome> {
  const { state } = holder.answer;
  const isAsked = state === 'needed' || state === 'failed';
  if (!isAsked || holder.choosing !== null || holder.closing !== null) {
    return NOT_ASKED;
  }
  const { unended } = holder;
  if (unended !== null) {
    return told(holder, folder, refusalWhileUnended(unended));
  }
  const returned = Promise.withResolvers<void>();
  holder.choosing = returned.promise;
  try {
    const outcome = await checkAndRecord(holder, folder);
    return told(holder, folder, outcome);
  } finally {
    holder.choosing = null;
    returned.resolve();
  }
}

async function checkAndRecord(holder: Holder, folder: string): Promise<ChooseOutcome> {
  const { setup } = holder;
  const { checkDataFolder, recordChoice } = setup.folders;
  const places = { programFolder: setup.programFolder, serviceFolder: setup.serviceFolder };
  const checked = await within(() => checkDataFolder(folder, places), CHECK_LIMIT_MS);
  if (checked.kind === 'silent') {
    giveUp(holder, { step: 'check', folder }, checked.ended.then(checkEnd));
  }
  if (checked.kind !== 'answered') {
    const cause = missReason(checked, CHECK_LIMIT_MS);
    return { kind: 'refused', problem: { code: 'not_checked', cause } };
  }
  const verdict = checked.value;
  if (!verdict.ok) {
    return { kind: 'refused', problem: verdict.problem };
  }
  // Read before the next wait: the verdict is the check's object.
  const chosen = verdict.folder;
  if (holder.closing !== null) {
    return NOT_ASKED;
  }
  const recorded = await within(() => recordChoice(setup.serviceFolder, chosen), RECORD_LIMIT_MS);
  if (recorded.kind === 'silent') {
    giveUp(holder, { step: 'record', folder: chosen }, recorded.ended.then(writeEnd));
  }
  if (recorded.kind !== 'answered') {
    return { kind: 'not_recorded', cause: missReason(recorded, RECORD_LIMIT_MS) };
  }
  if (holder.closing !== null) {
    setup.journal(
      `backend: the choice of ${JSON.stringify(chosen)} was recorded while the backend was ` +
        'closing: the next start opens it\n',
    );
    return NOT_ASKED;
  }
  beginOpening(holder, chosen);
  return { kind: 'opening', folder: chosen };
}

// A call given up on goes on inside the system: until it ends, a new choice is refused with its
// reason, so that two checks or two writes of the record never run at once. Its end changes no
// state and opens nothing; close() does not wait for it.
function giveUp(holder: Holder, unended: Unended, endText: Promise<string>): void {
  const { journal } = holder.setup;
  const call = callName(unended);
  const limitMs = unended.step === 'check' ? CHECK_LIMIT_MS : RECORD_LIMIT_MS;
  journal(
    `backend: ${call} gave no answer within ${seconds(limitMs)} s and is no longer waited for\n`,
  );
  holder.unended = unended;
  void endText.then((end) => {
    holder.unended = null;
    journal(`backend: ${call} that was given up on has ended: ${end}\n`);
  });
}

// The new choice is neither checked nor written: it is refused as not checked, whichever call it
// waits for.
function refusalWhileUnended(unended: Unended): ChooseOutcome {
  const earlier =
    unended.step === 'record'
      ? 'an earlier write of the record'
      : `an earlier check of ${JSON.stringify(unended.folder)}`;
  return { kind: 'refused', problem: { code: 'not_checked', cause: `${earlier} has not ended` } };
}

// The folder comes from the request: JSON keeps a line break in it from starting a new line of
// the journal. A choice taken is told by the opening, by the folder the check gave.
function told(holder: Holder, folder: string, outcome: ChooseOutcome): ChooseOutcome {
  const { journal } = holder.setup;
  const name = JSON.stringify(folder);
  if (outcome.kind === 'refused') {
    journal(`backend: the chosen folder ${name} is refused: ${problemText(outcome.problem)}\n`);
  }
  if (outcome.kind === 'not_recorded') {
    journal(`backend: the choice of ${name} is not recorded: ${outcome.cause}\n`);
  }
  return outcome;
}

function callName(unended: Unended): string {
  const name = JSON.stringify(unended.folder);
  if (unended.step === 'check') {
    return `the check of ${name}`;
  }
  return `the write of the record for ${name}`;
}

function checkEnd(end: Ended<FolderVerdict>): string {
  if (end.kind === 'rejected') {
    return `it failed: ${reasonOf(end.error)}`;
  }
  const verdict = end.value;
  if (!verdict.ok) {
    return `it refused the folder: ${problemText(verdict.problem)}`;
  }
  return 'it accepted the folder';
}

function writeEnd(end: Ended<void>): string {
  if (end.kind === 'rejected') {
    return `it failed: ${reasonOf(end.error)}`;
  }
  return 'the record now names that folder';
}

function problemText(problem: FolderProblem): string {
  if (problem.code === 'too_long') {
    return `${problem.code}: over ${problem.limit} characters`;
  }
  if ('cause' in problem) {
    return `${problem.code}: ${problem.cause}`;
  }
  return problem.code;
}

function beginOpening(holder: Holder, folder: string): void {
  holder.setup.journal(`backend: opening the database in ${folder}\n`);
  holder.answer = { state: 'opening', folder };
  holder.opening = openDatabase(holder, folder);
}

// Never rejects: a database that did not open is told in the journal and, unless close() was
// asked, becomes the state. A database that arrives after close() was asked is never shown as
// ready: close() closes it. The opening has no limit here, and two of its waits have none in the
// database's code either: the cluster's creation and the wait for the migrations' lock. Until
// they end, the state stays `opening`.
async function openDatabase(holder: Holder, folder: string): Promise<OpenData | null> {
  const { open, journal } = holder.setup;
  let database: OpenData;
  try {
    database = await open({ dataFolder: folder, onLog: journal });
  } catch (error) {
    const reason = reasonOf(error);
    journal(`backend: the database in ${folder} did not open: ${reason}\n`);
    if (holder.closing === null) {
      holder.answer = { state: 'failed', folder, reason };
    }
    return null;
  }
  if (holder.closing === null) {
    holder.database = database;
    holder.answer = { state: 'ready', folder };
  }
  return database;
}

function close(holder: Holder): Promise<void> {
  holder.closing ??= closeOnce(holder);
  return holder.closing;
}

// No limit of its own. It first waits for a choice in flight to return: the choice sees the close
// at its next look and takes nothing more, and its own limits bound it, the check's and the
// write's together (25 s). A call that choice gave up on is not waited for. Then it ends when the
// opening ends and the open data closes: the queue's loop, waited for by a limit of its own, and
// the database, by the limits of the database's own code. Giving up earlier would leave its server
// running. Two waits of the opening have no limit there, the cluster's creation and the wait for
// the migrations' lock: while one of them hangs, so does close().
async function closeOnce(holder: Holder): Promise<void> {
  holder.database = null;
  const { answer } = holder;
  if (answer.state !== 'needed') {
    holder.answer = { state: 'failed', folder: answer.folder, reason: CLOSED };
  }
  await holder.choosing;
  const database = await holder.opening;
  if (database !== null) {
    await database.close();
  }
}

/** Waits for a call at most `limitMs`; a call that answers first clears the limit's timer. */
function within<T>(call: () => Promise<T>, limitMs: number): Promise<Timed<T>> {
  const ended = endOfCall(call);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silence = new Promise<Timed<T>>((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: 'silent', ended });
    }, limitMs);
  });
  return Promise.race([ended, silence]).finally(() => {
    clearTimeout(timer);
  });
}

// The call's answer or its error, also when it throws before it gives a promise. It never
// rejects, so a call given up on that fails later is no unhandled rejection.
async function endOfCall<T>(call: () => Promise<T>): Promise<Ended<T>> {
  try {
    return { kind: 'answered', value: await call() };
  } catch (error) {
    return { kind: 'rejected', error };
  }
}

function missReason(miss: Rejected | Silent<unknown>, limitMs: number): string {
  if (miss.kind === 'rejected') {
    return reasonOf(miss.error);
  }
  return `no answer within ${seconds(limitMs)} s`;
}

function seconds(ms: number): number {
  return ms / MS_PER_SECOND;
}
