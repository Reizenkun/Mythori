import { reasonOf } from '@mythori/data/errors/index.ts';
import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import type { LinkState } from '@mythori/machine/src/data-link/index.ts';
import { recordBody } from './journal-text.ts';

/**
 * Journals how the user machine stands to data, one record for each change. The machine tries
 * again for as long as the link is broken: a break that would give the record before it once more
 * is not written. A break's reason may hold data's own text, of any length: it is cut and cleaned.
 */
export function linkJournal(write: JournalWrite): (state: LinkState) => void {
  // What the last break's record says; null while no break stands since the last link.
  let written: string | null = null;
  return (state) => {
    if (state.status === 'linked') {
      write('backend: the user machine is linked to data\n');
      written = null;
      return;
    }
    if (state.status === 'refused') {
      write(`backend: data does not take this user machine: ${state.reason}\n`);
      return;
    }
    const body = recordBody(reasonOf(state.reason));
    if (body !== written) {
      write(`backend: the user machine is not linked to data and tries again: ${body}\n`);
      written = body;
    }
  };
}
