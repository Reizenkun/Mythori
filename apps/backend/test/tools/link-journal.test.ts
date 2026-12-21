import type { LinkState } from '@mythori/machine/src/data-link/index.ts';
import { describe, expect, test } from 'vitest';
import { linkJournal } from '../../src/tools/link-journal.ts';

const LINKED: LinkState = { status: 'linked' };
const LINKED_LINE = 'backend: the user machine is linked to data\n';

function waiting(reason: string, attempt = 1): LinkState {
  return { status: 'waiting', reason, attempt };
}

function waitingLine(reason: string): string {
  return `backend: the user machine lost data: ${reason}\n`;
}

// What the journal holds after these states, record by record.
function journalOf(...states: LinkState[]): string[] {
  const records: string[] = [];
  const tell = linkJournal((text) => {
    records.push(text);
  });
  for (const state of states) {
    tell(state);
  }
  return records;
}

describe('linkJournal', () => {
  test('writes a line for each state', () => {
    const refused: LinkState = { status: 'refused', reason: 'machine_older' };
    expect(journalOf(LINKED, waiting('data ended the event stream'), refused)).toEqual([
      LINKED_LINE,
      waitingLine('data ended the event stream'),
      'backend: data does not take this user machine: machine_older\n',
    ]);
  });

  test('writes a link each time it comes', () => {
    expect(journalOf(LINKED, waiting('A'), LINKED)).toEqual([
      LINKED_LINE,
      waitingLine('A'),
      LINKED_LINE,
    ]);
  });

  test('writes a reason that repeats once', () => {
    expect(journalOf(waiting('A', 1), waiting('A', 2), waiting('A', 3))).toEqual([
      waitingLine('A'),
    ]);
  });

  test('writes every change of the reason, a return to an earlier one too', () => {
    expect(journalOf(waiting('A', 1), waiting('B', 2))).toEqual([
      waitingLine('A'),
      waitingLine('B'),
    ]);
    expect(journalOf(waiting('A', 1), waiting('B', 2), waiting('A', 3))).toEqual([
      waitingLine('A'),
      waitingLine('B'),
      waitingLine('A'),
    ]);
  });

  test('writes the same reason again once a link came between', () => {
    expect(journalOf(waiting('A'), LINKED, waiting('A'))).toEqual([
      waitingLine('A'),
      LINKED_LINE,
      waitingLine('A'),
    ]);
  });

  test('keeps a reason of two lines in one record', () => {
    expect(journalOf(waiting('data cannot be reached:\r\nbackend: no such host\n'))).toEqual([
      'backend: the user machine lost data: data cannot be reached:\n  backend: no such host\n',
    ]);
  });
});
