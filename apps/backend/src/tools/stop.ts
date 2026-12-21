import { reasonOf } from '@mythori/data/errors/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import type { LocalData } from '../location/types/location.ts';
import type { ListeningServer } from '../types/launch.ts';
import type { StopEnd, StopStep } from '../types/stop.ts';

// The shell's own limit for the whole stop, its STOP_LIMIT, is to hold the sum of the steps'
// limits, the 2 s the journal's last line may take and 3 s more: a limit changed or a step added
// here changes it too.

/** How long the listener may take to close: it cuts every connection, so nothing holds it long. */
export const LISTENER_CLOSE_LIMIT_MS = 5_000;

/**
 * How long the local data may take to close. By itself it may take about two minutes, and has no
 * end while a database is still being opened. When the limit runs out the process exits while the
 * close is still under way. On Windows a PostgreSQL still stopping is then cut off together with
 * the process, because Node holds the children it starts in a job object that ends them with it,
 * and the next start begins with a recovery. Elsewhere it goes on, left to whoever holds the
 * process tree.
 */
export const DATABASE_CLOSE_LIMIT_MS = 20_000;

/** The exit code of a stop in which something failed to close or did not close in time. */
export const STOP_NOT_IN_ORDER_EXIT_CODE = 75;

export const STOPPED_IN_ORDER_LINE = 'backend: stopped in order\n';
export const STOPPED_NOT_IN_ORDER_LINE = 'backend: stopped, not in order\n';

/** How one step ended, in the journal's words. */
interface StepEnding {
  isClosed: boolean;
  text: string;
}

/**
 * What the backend closes when it stops, in this order: the listener first, so that no request
 * comes for a database that is closing.
 */
export function stopSteps(server: ListeningServer, data: LocalData): StopStep[] {
  return [
    { name: 'the listener', limitMs: LISTENER_CLOSE_LIMIT_MS, run: () => server.close() },
    { name: 'the database', limitMs: DATABASE_CLOSE_LIMIT_MS, run: () => data.close() },
  ];
}

/**
 * Runs the steps one after another, each under its own limit, and writes to the journal how each
 * ended. A step that failed or ran out of its time does not keep the next from running; one that
 * ran out is no longer waited for, and its later end is not told. Never rejects.
 */
export async function runStop(steps: readonly StopStep[], journal: JournalWrite): Promise<StopEnd> {
  // A copy, taken before the first wait: the caller's list may change while a step closes.
  const asked = steps.map(({ name, limitMs, run }) => ({ name, limitMs, run }));
  let isInOrder = true;
  for (const step of asked) {
    const ending = await endingOf(step);
    journal(`backend: stop: ${step.name} ${ending.text}\n`);
    if (!ending.isClosed) {
      isInOrder = false;
    }
  }
  if (!isInOrder) {
    return { exitCode: STOP_NOT_IN_ORDER_EXIT_CODE, lastLine: STOPPED_NOT_IN_ORDER_LINE };
  }
  return { exitCode: 0, lastLine: STOPPED_IN_ORDER_LINE };
}

/** Runs the step and waits for its end at most its limit; an end that comes first clears the timer. */
function endingOf(step: StopStep): Promise<StepEnding> {
  const ended = endOfRun(step.run);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ranOut = new Promise<StepEnding>((resolve) => {
    timer = setTimeout(() => {
      resolve({ isClosed: false, text: `had not ended in ${step.limitMs} ms` });
    }, step.limitMs);
  });
  return Promise.race([ended, ranOut]).finally(() => {
    clearTimeout(timer);
  });
}

// Never rejects, so a step that fails after its limit is no unhandled rejection. A throw before
// the step gives a promise is a failure like any other.
async function endOfRun(run: StopStep['run']): Promise<StepEnding> {
  try {
    await run();
    return { isClosed: true, text: 'is closed' };
  } catch (error) {
    return { isClosed: false, text: `failed: ${reasonOf(error)}` };
  }
}
