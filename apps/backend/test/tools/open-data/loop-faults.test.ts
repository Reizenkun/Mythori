import type { Fault } from '@mythori/data/queue/index.ts';
import { describe, expect, test } from 'vitest';
import {
  loopFaultJournal,
  MAX_HELD_FAULTS,
  REPEAT_QUIET_MS,
} from '../../../src/tools/open-data/loop-faults.ts';

const START_MS = Date.UTC(2026, 11, 22, 10, 0, 0);
const START = '2026-12-22T10:00:00.000Z';
/** The last moment at which a fault written at the start is only counted. */
const LAST_QUIET_MS = REPEAT_QUIET_MS - 1;
const LEAD_LOST: Fault = { where: 'lead', message: 'the lead of the queue was lost: gone' };

function timeAfter(ms: number): string {
  return new Date(START_MS + ms).toISOString();
}

/** The line of a fault that had nothing counted, written the given time after the start. */
function firstLine({ where, message }: Fault, afterMs = 0): string {
  return `backend: the queue's loop at ${timeAfter(afterMs)}, ${where}: ${message}\n`;
}

/** The line of counts alone, of a fault last written at the start. */
function countLine({ where, message }: Fault, repeats: number): string {
  return `backend: the queue's loop, ${where}, ${repeats} more of the same since ${START}: ${message}\n`;
}

/** A journal of the loop's faults on a clock and a write the test drives. */
function journalOf() {
  const lines: string[] = [];
  let passedMs = 0;
  let isBroken = false;
  const write = (text: string): void => {
    if (isBroken) {
      throw new Error('the journal is full');
    }
    lines.push(text);
  };
  const { sink, flush } = loopFaultJournal(write, () => START_MS + passedMs);
  return {
    lines,
    flush,
    /** Tells the fault at the given time after the start. */
    tell: (fault: Fault, atMs = passedMs): void => {
      passedMs = atMs;
      sink(fault);
    },
    breakWrite: (isNowBroken: boolean): void => {
      isBroken = isNowBroken;
    },
    /** The lines written since the last call. */
    taken: (): string[] => lines.splice(0),
  };
}

/** As many faults as the journal remembers, each with a message of its own. */
function manyFaults(): Fault[] {
  return Array.from({ length: MAX_HELD_FAULTS }, (_, index) => ({
    where: 'job',
    message: `job ${index}: its heartbeat failed`,
  }));
}

describe('a fault that comes for the first time', () => {
  test.each<Fault['where']>(['lead', 'pass', 'job', 'event', 'stop'])(
    'of %s is a line with its time, its place and its message',
    (where) => {
      const journal = journalOf();
      journal.tell({ where, message: 'the database is gone' }, 1_500);
      expect(journal.lines).toEqual([
        `backend: the queue's loop at 2026-12-22T10:00:01.500Z, ${where}: the database is gone\n`,
      ]);
    },
  );

  test('is one record, whatever line breaks its message holds', () => {
    const journal = journalOf();
    journal.tell({ where: 'pass', message: 'one\nbackend: stop asked' });
    journal.tell({ where: 'pass', message: 'two\r\nbackend: stop asked\r\n' });
    expect(journal.lines).toEqual([
      `backend: the queue's loop at ${START}, pass: one\n  backend: stop asked\n`,
      `backend: the queue's loop at ${START}, pass: two\n  backend: stop asked\n`,
    ]);
  });

  test('is told by its place and its message alone: its cause is never read', () => {
    const journal = journalOf();
    const unreadable: Fault = {
      ...LEAD_LOST,
      get cause(): unknown {
        throw new Error('the cause was read');
      },
    };
    journal.tell(unreadable);
    const marker = 'a parameter of the query';
    const message = 'job 7: its end could not be recorded';
    journal.tell({ where: 'job', message, cause: new Error(marker), jobId: 7 });
    expect(journal.lines).toEqual([firstLine(LEAD_LOST), firstLine({ where: 'job', message })]);
    expect(journal.lines.join('')).not.toContain(marker);
  });
});

describe('a fault that comes again', () => {
  test('is counted while its line is young, and written after that with the count and the time of that line', () => {
    const journal = journalOf();
    journal.tell(LEAD_LOST);
    journal.tell(LEAD_LOST, LAST_QUIET_MS);
    expect(journal.taken()).toEqual([firstLine(LEAD_LOST)]);

    journal.tell(LEAD_LOST, REPEAT_QUIET_MS);
    const { message } = LEAD_LOST;
    expect(journal.taken()).toEqual([
      `backend: the queue's loop at ${timeAfter(REPEAT_QUIET_MS)}, lead, after 1 more of the same since ${START}: ${message}\n`,
    ]);

    // Its count starts again with that line.
    journal.tell(LEAD_LOST, REPEAT_QUIET_MS + 1);
    expect(journal.taken()).toEqual([]);
    journal.tell(LEAD_LOST, 2 * REPEAT_QUIET_MS);
    expect(journal.taken()).toEqual([
      `backend: the queue's loop at ${timeAfter(2 * REPEAT_QUIET_MS)}, lead, after 1 more of the same since ${timeAfter(REPEAT_QUIET_MS)}: ${message}\n`,
    ]);
  });

  test('after the quiet time with nothing counted is written as the first time', () => {
    const journal = journalOf();
    journal.tell(LEAD_LOST);
    journal.tell(LEAD_LOST, REPEAT_QUIET_MS);
    expect(journal.lines).toEqual([firstLine(LEAD_LOST), firstLine(LEAD_LOST, REPEAT_QUIET_MS)]);
  });

  test.each<{ what: string; other: Fault }>([
    { what: 'message', other: { ...LEAD_LOST, message: 'the lead of the queue was lost: again' } },
    { what: 'place', other: { ...LEAD_LOST, where: 'stop' } },
  ])(
    'is not another one that differs only in its $what: each is written and counted on its own',
    ({ other }) => {
      const journal = journalOf();
      journal.tell(LEAD_LOST);
      journal.tell(other);
      journal.tell(LEAD_LOST, 1);
      journal.tell(other, 1);
      journal.tell(other, 2);
      expect(journal.taken()).toEqual([firstLine(LEAD_LOST), firstLine(other)]);
      journal.flush();
      expect(journal.lines).toEqual([countLine(LEAD_LOST, 1), countLine(other, 2)]);
    },
  );

  test('on a clock that went back is written', () => {
    const journal = journalOf();
    journal.tell(LEAD_LOST);
    journal.tell(LEAD_LOST, -1);
    expect(journal.lines).toEqual([firstLine(LEAD_LOST), firstLine(LEAD_LOST, -1)]);
  });
});

describe('with as many faults remembered as there is room for', () => {
  test('a new one is written each time it comes, and one remembered is still counted', () => {
    const journal = journalOf();
    const many = manyFaults();
    for (const fault of many) {
      journal.tell(fault);
    }
    expect(journal.taken()).toEqual(many.map((fault) => firstLine(fault)));

    journal.tell(LEAD_LOST, 1);
    journal.tell(LEAD_LOST, 2);
    expect(journal.taken()).toEqual([firstLine(LEAD_LOST, 1), firstLine(LEAD_LOST, 2)]);

    const first = many[0] as Fault;
    journal.tell(first, 3);
    expect(journal.taken()).toEqual([]);
    journal.flush();
    expect(journal.lines).toEqual([countLine(first, 1)]);
  });

  test('those whose quiet time is over make room: their counts are written, then the new one, which is remembered', () => {
    const journal = journalOf();
    const many = manyFaults();
    for (const fault of many) {
      journal.tell(fault);
    }
    const counted = [many[2], many[40], many[99]] as Fault[];
    for (const fault of counted.toReversed()) {
      journal.tell(fault, 1);
    }
    journal.taken();

    journal.tell(LEAD_LOST, REPEAT_QUIET_MS);
    expect(journal.taken()).toEqual([
      ...counted.map((fault) => countLine(fault, 1)),
      firstLine(LEAD_LOST, REPEAT_QUIET_MS),
    ]);
    journal.tell(LEAD_LOST, REPEAT_QUIET_MS + 1);
    expect(journal.taken()).toEqual([]);
  });
});

describe('the counts still held', () => {
  test('are written in the order the faults first came, none for a fault that did not come again, and once', () => {
    const journal = journalOf();
    const [first, second, third] = manyFaults() as [Fault, Fault, Fault];
    for (const fault of [first, second, third, third, first, third]) {
      journal.tell(fault);
    }
    journal.taken();

    journal.flush();
    expect(journal.taken()).toEqual([countLine(first, 1), countLine(third, 2)]);
    journal.flush();
    expect(journal.taken()).toEqual([]);

    // Nothing is remembered: the same fault is a new one.
    journal.tell(first, 1);
    journal.tell(second, 1);
    expect(journal.lines).toEqual([firstLine(first, 1), firstLine(second, 1)]);
  });
});

describe('a journal that does not take a line', () => {
  test('makes neither the sink nor the flush throw, and the fault is written when it comes again', () => {
    const journal = journalOf();
    journal.breakWrite(true);
    journal.tell(LEAD_LOST);
    journal.flush();
    journal.breakWrite(false);
    journal.tell(LEAD_LOST, 1);
    expect(journal.lines).toEqual([firstLine(LEAD_LOST, 1)]);
  });

  test('leaves the count of a repeated fault as it was, for its next line', () => {
    const journal = journalOf();
    journal.tell(LEAD_LOST);
    journal.tell(LEAD_LOST, 1);
    journal.breakWrite(true);
    journal.tell(LEAD_LOST, REPEAT_QUIET_MS);
    journal.breakWrite(false);
    journal.taken();
    journal.tell(LEAD_LOST, REPEAT_QUIET_MS + 1);
    const time = timeAfter(REPEAT_QUIET_MS + 1);
    expect(journal.lines).toEqual([
      `backend: the queue's loop at ${time}, lead, after 1 more of the same since ${START}: ${LEAD_LOST.message}\n`,
    ]);
  });

  test('leaves a count that was not written for the next flush', () => {
    const journal = journalOf();
    journal.tell(LEAD_LOST);
    journal.tell(LEAD_LOST, 1);
    journal.taken();
    journal.breakWrite(true);
    journal.flush();
    journal.breakWrite(false);
    journal.flush();
    expect(journal.lines).toEqual([countLine(LEAD_LOST, 1)]);
  });
});
