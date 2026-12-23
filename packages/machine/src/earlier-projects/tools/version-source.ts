import type { ChangedBy } from '@mythori/shared/types/projects.ts';
import type { EarlierRevision, EarlierRows } from '../types/earlier.ts';
import type { Making, VersionSource } from '../types/version-source.ts';
import { EarlierRefusal, listed } from './refusal.ts';
import { storedObject } from './stored-json.ts';

interface SourcesOfHistory {
  /** One for each entry, in the order of the entries. */
  sources: VersionSource[];
  counts: { modelUnknown: number; jobGone: number; undoneToUnknown: number };
}

interface HistoryForm {
  origin: string;
  hasJob: boolean;
  isReason: (reason: string | null) => boolean;
  making: Making | 'instruction';
}

const DECISION_UNDONE = 'undo';
const JOINED = 'merge';
const JOIN_UNDONE = 'unmerge';

const isNone = (reason: string | null) => reason === null;
const isCategory = (reason: string | null) => reason !== null && reason !== '';
const startsWith = (start: string) => (reason: string | null) => reason?.startsWith(start) === true;

// The forms this reader takes. One that is not here refuses the project: taken by a guess, a
// human's text could pass for a model's, and the program would write over it. A text put back has
// the origin and the job of the entry that wrote it, and a reason of its own: when that entry is
// not found, the first form of that origin and job here tells, unless it tells of a model.
const FORMS: readonly HistoryForm[] = [
  { origin: 'translator', hasJob: true, isReason: isNone, making: 'model' },
  { origin: 'typography', hasJob: true, isReason: isNone, making: 'model' },
  { origin: 'qa', hasJob: true, isReason: isCategory, making: 'model' },
  { origin: 'qa', hasJob: false, isReason: isCategory, making: 'proposal' },
  {
    origin: 'translator',
    hasJob: false,
    isReason: (reason) => reason === 'conflict: job',
    making: 'proposal',
  },
  {
    origin: 'user',
    hasJob: false,
    isReason: (reason) => reason === null || reason === 'review: edit',
    making: 'human',
  },
  { origin: 'user', hasJob: false, isReason: (reason) => reason === JOINED, making: 'join' },
  { origin: 'bulk', hasJob: false, isReason: startsWith('replace: '), making: 'word' },
  { origin: 'bulk', hasJob: true, isReason: startsWith('instruction: '), making: 'instruction' },
  { origin: 'assistant', hasJob: false, isReason: startsWith('assistant #'), making: 'word' },
  { origin: 'assistant', hasJob: false, isReason: startsWith('redo #'), making: 'word' },
  { origin: 'assistant', hasJob: false, isReason: startsWith('undo #'), making: 'undo' },
];

// What of an entry a refusal may show. The file is the user's: any other word of it stays there.
const SHOWN_ORIGINS = ['translator', 'typography', 'qa', 'user', 'bulk', 'import', 'assistant'];
const SHOWN_REASONS = [DECISION_UNDONE, JOIN_UNDONE, JOINED, 'review: edit', 'conflict: job'];
const SHOWN_STARTS = ['replace: ', 'instruction: ', 'assistant #', 'undo #', 'redo #', 'review: '];

const CHANGED_BY: Readonly<Record<Exclude<Making, 'undo'>, ChangedBy>> = {
  model: 'model',
  run: 'model',
  human: 'human',
  proposal: 'on_human_word',
  join: 'on_human_word',
  word: 'on_human_word',
  doubt: 'on_human_word',
};

/** Who wrote a text a line has had. */
type TextSource = Omit<VersionSource, 'reason'>;

interface History {
  basisOfJob: ReadonlyMap<number, string | null>;
  modelOfAttempt: ReadonlyMap<string, string | null>;
  /** The entries of each line so far, in their order. */
  entriesOfLine: Map<string, { entry: EarlierRevision; source: TextSource }[]>;
  counts: SourcesOfHistory['counts'];
}

/** Who made each entry of the history, and by which model. */
export function sourcesOf(rows: EarlierRows): SourcesOfHistory {
  const history: History = {
    basisOfJob: new Map(rows.jobs.map((job) => [job.id, job.basis])),
    modelOfAttempt: new Map(rows.attempts.map(({ attemptId, model }) => [attemptId, model])),
    entriesOfLine: new Map(),
    counts: { modelUnknown: 0, jobGone: 0, undoneToUnknown: 0 },
  };
  const unknownForms = new Map<string, number>();
  const sources: VersionSource[] = [];
  for (const entry of rows.revisions) {
    const form = formOf(entry);
    if (form === undefined) {
      const name = nameOfForm(entry);
      unknownForms.set(name, (unknownForms.get(name) ?? 0) + 1);
    } else {
      sources.push(sourceOf(entry, form, history));
    }
  }
  if (unknownForms.size > 0) {
    const forms = [...unknownForms].map(([name, entries]) => `${name}: ${entries}`);
    throw new EarlierRefusal(
      'unknown_history_form',
      `the history of the lines has entries of a form this program does not know (${listed(forms)})`,
    );
  }
  return { sources, counts: history.counts };
}

function formOf(entry: EarlierRevision): HistoryForm | undefined {
  const hasJob = entry.jobId !== null;
  const forms = FORMS.filter((form) => form.origin === entry.origin && form.hasJob === hasJob);
  return isPutBack(entry) ? forms[0] : forms.find((form) => form.isReason(entry.reason));
}

/** Whether the program put back a text the line had before a decision or a join. */
function isPutBack({ reason }: EarlierRevision): boolean {
  return reason === DECISION_UNDONE || reason === JOIN_UNDONE;
}

function nameOfForm({ origin, jobId, reason }: EarlierRevision): string {
  const by = SHOWN_ORIGINS.includes(origin) ? origin : 'another origin';
  const job = jobId === null ? 'without a job' : 'with a job';
  return `${by} ${job} and ${nameOfReason(reason)}`;
}

function nameOfReason(reason: string | null): string {
  if (reason === null) {
    return 'no reason';
  }
  if (SHOWN_REASONS.includes(reason)) {
    return `the reason "${reason}"`;
  }
  const start = SHOWN_STARTS.find((known) => reason.startsWith(known));
  return start === undefined ? 'another reason' : `a reason that starts with "${start}"`;
}

function sourceOf(entry: EarlierRevision, form: HistoryForm, history: History): VersionSource {
  const source = textSourceOf(entry, form, history);
  const entries = history.entriesOfLine.get(entry.lineUid) ?? [];
  entries.push({ entry, source });
  history.entriesOfLine.set(entry.lineUid, entries);
  return { ...source, reason: reasonOf(entry) };
}

function textSourceOf(entry: EarlierRevision, form: HistoryForm, history: History): TextSource {
  if (form.making === 'undo') {
    // The assistant's own undo names neither the origin nor the job of the text it gives back.
    const earlier = earlierSource(entry, history, () => true);
    const { changedBy, modelId } = earlier ?? { changedBy: 'on_human_word', modelId: null };
    return { changedBy, modelId, making: 'undo' };
  }
  const earlier = isPutBack(entry)
    ? earlierSource(entry, history, (known) => isGivenBackBy(entry, known))
    : undefined;
  if (earlier !== undefined) {
    return { ...earlier, modelId: modelOf(entry, history, earlier.modelId) };
  }
  const told = form.making === 'instruction' ? instructedBy(entry, history) : form.making;
  const making = isPutBack(entry) ? keptFromModels(told) : told;
  return { changedBy: CHANGED_BY[making], modelId: modelOf(entry, history, null), making };
}

// The history may show that a human wrote the very text that was put back as a model's. A line kept
// from the models by mistake is a line nobody rewrites; the other mistake loses a person's text.
function keptFromModels(making: Exclude<Making, 'undo'>): Exclude<Making, 'undo'> {
  if (making === 'model') {
    return 'doubt';
  }
  return making === 'run' ? 'word' : making;
}

/** The source of the newest earlier entry of the line that has the text and is a wanted one. */
function earlierSource(
  { lineUid, text }: EarlierRevision,
  { entriesOfLine, counts }: History,
  isWanted: (known: EarlierRevision) => boolean,
): TextSource | undefined {
  const entries = entriesOfLine.get(lineUid) ?? [];
  const found = entries.findLast(({ entry }) => entry.text === text && isWanted(entry));
  if (found === undefined) {
    counts.undoneToUnknown += 1;
  }
  return found?.source;
}

// Two jobs may have written one text by two models, so the text alone does not name the entry. A
// join undone gives back what stood before the join, whose own entry can have the same text.
function isGivenBackBy(entry: EarlierRevision, known: EarlierRevision): boolean {
  const isJoin = entry.reason === JOIN_UNDONE && known.reason === JOINED;
  return known.origin === entry.origin && known.jobId === entry.jobId && !isJoin;
}

/** The run gives itself an instruction too, to shorten a line: the basis of its job says so. */
function instructedBy({ jobId }: EarlierRevision, { basisOfJob, counts }: History): 'run' | 'word' {
  const basis = jobId === null ? null : (basisOfJob.get(jobId) ?? null);
  if (jobId === null || basis === null) {
    counts.jobGone += 1;
    return 'word';
  }
  const { fit } = storedObject(basis, { table: 'app_jobs', column: 'basis', id: jobId });
  return fit === 'run' ? 'run' : 'word';
}

/** The model the entry's own attempt names, else the one that is known for its text already. */
function modelOf(
  { jobId, attemptId }: EarlierRevision,
  { modelOfAttempt, counts }: History,
  known: string | null,
): string | null {
  if (jobId === null) {
    return known;
  }
  const named = attemptId === null ? null : (modelOfAttempt.get(attemptId) ?? null);
  const model = named ?? known;
  if (model === null) {
    counts.modelUnknown += 1;
  }
  return model;
}

function reasonOf(entry: EarlierRevision): string | null {
  const { origin, reason } = entry;
  if (origin === 'typography') {
    return origin;
  }
  const isCheck = origin === 'qa' && !isPutBack(entry);
  return isCheck ? `check: ${reason}` : reason;
}
