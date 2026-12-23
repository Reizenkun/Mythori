import { linesBundle } from '@mythori/shared/contract/project-bundle.ts';
import { openEarlier } from '../store/earlier-database.ts';
import { countRows, readRows } from '../store/read-rows.ts';
import type { EarlierReadRefusal, ReaderAnswer } from '../types/earlier-read.ts';
import { linesBundleOf } from './lines-bundle.ts';
import { causeOf, cut, EarlierRefusal, listed } from './refusal.ts';

const FIELD_CHARACTERS = 60;

/**
 * Reads one project out of the file's bytes. It holds its thread for as long as it works, and it
 * throws nothing: every failure is an answer.
 */
export function readerAnswer(bytes: Uint8Array, projectId: string): ReaderAnswer {
  try {
    return readProject(bytes, projectId);
  } catch (error) {
    if (error instanceof EarlierRefusal) {
      return refused(error.reason, error.message);
    }
    return refused('reader_failed', `the project could not be read: ${causeOf(error)}`);
  }
}

function readProject(bytes: Uint8Array, projectId: string): ReaderAnswer {
  const opened = openEarlier(bytes);
  if (opened.kind === 'refused') {
    return opened;
  }
  const { database } = opened;
  try {
    // Before the count, whose query fails on an adapter's text that is no JSON without naming it.
    const { bundle, mapped } = linesBundleOf(readRows(database, projectId));
    const counts = countRows(database, projectId);
    const checked = linesBundle.safeParse(bundle);
    if (!checked.success) {
      // By place and kind alone: a message of the schema may quote the user's text.
      const issues = checked.error.issues.map((issue) => {
        const fields = issue.code === 'unrecognized_keys' ? ` ${issue.keys.join(', ')}` : '';
        return `${issue.path.join('.')} (${issue.code}${cut(fields, FIELD_CHARACTERS)})`;
      });
      const detail = `the project holds what the import does not take: ${listed(issues)}`;
      return refused('bundle_refused', detail);
    }
    return { kind: 'read', bundle: checked.data, counts, mapped };
  } finally {
    database.close();
  }
}

function refused(reason: EarlierReadRefusal, detail: string): ReaderAnswer {
  return { kind: 'refused', reason, detail };
}
