import type { Fault, FaultSink } from '@mythori/data/queue/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import { recordBody } from '../journal-text.ts';

/** How long after a fault's line the same fault is counted and not written. */
export const REPEAT_QUIET_MS = 60_000;

/** How many faults are remembered at once: a new one beyond them is written each time it comes. */
export const MAX_HELD_FAULTS = 100;

/** A fault the journal has a line of. */
interface HeldFault {
  where: Fault['where'];
  message: string;
  /** When its last line was written. */
  writtenAt: number;
  /** How many times it has come since that line. */
  repeats: number;
}

function timeText(ms: number): string {
  return new Date(ms).toISOString();
}

function repeatsText({ repeats, writtenAt }: HeldFault): string {
  return `${repeats} more of the same since ${timeText(writtenAt)}`;
}

/** Whether the fault is still only counted: its line is young, and the clock has not gone back. */
function isQuiet({ writtenAt }: HeldFault, time: number): boolean {
  const passed = time - writtenAt;
  return passed >= 0 && passed < REPEAT_QUIET_MS;
}

/**
 * Journals the faults of the queue's loop. A pass comes about every two seconds, and a fault that
 * stands comes with each: its first line is written, and the same fault, told by its place and its
 * message, is counted for REPEAT_QUIET_MS and written again with the count. flush() writes the
 * counts still held, for a loop that has ended. What stands behind a fault is never read: it may
 * hold a query's parameters. `now` gives ms like Date.now. The sink and flush() never throw: a
 * line the journal did not take is lost, and its fault or its count is written the next time.
 */
export function loopFaultJournal(
  write: JournalWrite,
  now: () => number,
): { sink: FaultSink; flush(): void } {
  // By the fault's place and message, in the order their first lines were written.
  const held = new Map<string, HeldFault>();

  const isWritten = (line: string): boolean => {
    try {
      write(line);
      return true;
    } catch {
      return false;
    }
  };
  /** Forgets the fault, once its repeats, if any, are written. */
  const forget = (key: string, fault: HeldFault): void => {
    const { where, message, repeats } = fault;
    const line = `backend: the queue's loop, ${where}, ${repeatsText(fault)}: ${recordBody(message)}\n`;
    if (repeats === 0 || isWritten(line)) {
      held.delete(key);
    }
  };

  const sink: FaultSink = ({ where, message }) => {
    const time = now();
    const key = `${where}\n${message}`;
    const known = held.get(key);
    if (known !== undefined && isQuiet(known, time)) {
      known.repeats += 1;
      return;
    }
    if (known === undefined && held.size >= MAX_HELD_FAULTS) {
      for (const [heldKey, fault] of [...held]) {
        if (!isQuiet(fault, time)) {
          forget(heldKey, fault);
        }
      }
    }
    const after = known === undefined || known.repeats === 0 ? '' : `, after ${repeatsText(known)}`;
    const at = `at ${timeText(time)}, ${where}${after}`;
    if (!isWritten(`backend: the queue's loop ${at}: ${recordBody(message)}\n`)) {
      return;
    }
    if (known !== undefined) {
      known.writtenAt = time;
      known.repeats = 0;
    } else if (held.size < MAX_HELD_FAULTS) {
      held.set(key, { where, message, writtenAt: time, repeats: 0 });
    }
  };
  const flush = (): void => {
    for (const [key, fault] of [...held]) {
      forget(key, fault);
    }
  };
  return { sink, flush };
}
