import { factsBundle } from '@mythori/shared/contract/facts-bundle.ts';
import { linesBundle } from '@mythori/shared/contract/project-bundle.ts';
import { promptNames } from '@mythori/shared/schemas/project/prompt-names.ts';
import { openEarlier } from '../store/earlier-database.ts';
import { countRows, readRows } from '../store/read-rows.ts';
import type { EarlierReadRefusal, ReaderAnswer } from '../types/earlier-read.ts';
import { factsBundleOf } from './facts-bundle.ts';
import { linesBundleOf } from './lines-bundle.ts';
import { promptNamesOf } from './names/prompt-names.ts';
import { causeOf, cut, EarlierRefusal, listed } from './refusal.ts';

const FIELD_CHARACTERS = 60;

type SchemaError = NonNullable<ReturnType<typeof linesBundle.safeParse>['error']>;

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
    const rows = readRows(database, projectId);
    const lines = linesBundleOf(rows);
    const named = promptNamesOf(rows);
    const counts = countRows(database, projectId);
    const bundle = linesBundle.safeParse(lines.bundle);
    if (!bundle.success) {
      return notTaken(bundle.error.issues);
    }
    const names = promptNames.safeParse(named.names);
    if (!names.success) {
      return notTaken(names.error.issues, ['names']);
    }
    const { mark, project } = bundle.data;
    const known = factsBundleOf(rows, { mark, language: project.targetLanguage });
    const facts = factsBundle.safeParse(known.facts);
    if (!facts.success) {
      return notTaken(facts.error.issues, ['facts']);
    }
    return {
      kind: 'read',
      bundle: bundle.data,
      names: names.data,
      facts: facts.data,
      counts,
      mapped: { ...lines.mapped, ...named.mapped, ...known.mapped },
    };
  } finally {
    database.close();
  }
}

function notTaken(found: SchemaError['issues'], within: readonly string[] = []): ReaderAnswer {
  // By place and kind alone: a message of the schema may quote the user's text.
  const issues = found.map((issue) => {
    const fields = issue.code === 'unrecognized_keys' ? ` ${issue.keys.join(', ')}` : '';
    const place = [...within, ...issue.path].join('.');
    return `${place} (${issue.code}${cut(fields, FIELD_CHARACTERS)})`;
  });
  const detail = `the project holds what the import does not take: ${listed(issues)}`;
  return refused('bundle_refused', detail);
}

function refused(reason: EarlierReadRefusal, detail: string): ReaderAnswer {
  return { kind: 'refused', reason, detail };
}
