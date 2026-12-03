import { type ProcessFault, processFaultRecord } from '@mythori/data/unexpected-error/index.ts';
import type { FaultWatch } from '../types/process-faults.ts';

/** The exit code of a fault no request's handling caught, once its record is journaled. */
export const FAULT_EXIT_CODE = 70;

/** The exit code when the journal is gone: standard error failed or did not take the record. */
export const JOURNAL_LOST_EXIT_CODE = 74;

/**
 * How long the journal may take a fault's record before the process ends without it. The limit
 * ends only a write the stream takes asynchronously, a pipe on Linux. A file, and a pipe on
 * Windows, are written inside the call: a pipe nobody reads holds the process in the write, and
 * no timer runs (measured: an 8 MB write held the loop 2,174 ms). Under the shell the journal is
 * a file.
 */
export const FAULT_WRITE_LIMIT_MS = 2_000;

/**
 * Ends the process after a fault no request's handling caught: its record goes to the journal,
 * then the process exits with 70. Node's own report would print the error with every field it
 * holds, a failed query's parameters among them. Faults after the first are not journaled: one
 * record, one exit. A journal that fails ends the process with 74, and nothing more is written
 * to it. A journal that does not take the record in time ends it with 74 too, where the stream
 * takes the write asynchronously; a write the stream makes inside the call (a file, a pipe on
 * Windows) holds the process until it returns.
 */
export function watchProcessFaults(watch: FaultWatch): void {
  const { source, journal, exit } = watch;
  let isEnding = false;
  let hasExited = false;
  const exitOnce = (code: number): void => {
    if (hasExited) {
      return;
    }
    hasExited = true;
    exit(code);
  };
  const onFault = (kind: ProcessFault['kind'], error: unknown): void => {
    if (isEnding) {
      return;
    }
    isEnding = true;
    // Armed before the write: a write that never calls back must not hold the process.
    setTimeout(() => exitOnce(JOURNAL_LOST_EXIT_CODE), FAULT_WRITE_LIMIT_MS);
    const record = processFaultRecord({ at: new Date(), kind, error });
    try {
      journal.write(record, (writeError) => {
        exitOnce(writeError ? JOURNAL_LOST_EXIT_CODE : FAULT_EXIT_CODE);
      });
    } catch {
      exitOnce(JOURNAL_LOST_EXIT_CODE);
    }
  };
  source.on('uncaughtException', (error) => onFault('uncaught exception', error));
  source.on('unhandledRejection', (error) => onFault('unhandled rejection', error));
  // Without a listener a failing stream's error is itself an uncaught exception, and its record
  // would go to the same failing stream.
  journal.on('error', () => {
    isEnding = true;
    exitOnce(JOURNAL_LOST_EXIT_CODE);
  });
}
