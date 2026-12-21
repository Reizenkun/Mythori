import type { JournalWrite } from '@mythori/data/unexpected-error/index.ts';
import type { LinkState } from '@mythori/machine/src/data-link/index.ts';
import { recordBody } from './journal-text.ts';

/**
 * Journals how the user machine stands to data, one record for each change. The machine tries
 * again for as long as the link is broken: a break with the reason of the record before it is not
 * written again.
 */
export function linkJournal(write: JournalWrite): (state: LinkState) => void {
  // The reason of the last break written; null while no break stands since the last link.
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
    if (state.reason !== written) {
      write(`backend: the user machine lost data: ${recordBody(state.reason)}\n`);
      written = state.reason;
    }
  };
}
