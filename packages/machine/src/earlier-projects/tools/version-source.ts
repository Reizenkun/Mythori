import type { ChangedBy } from '@mythori/shared/types/projects.ts';
import type { EarlierRevision, EarlierRows } from '../types/earlier.ts';
import type { Making, VersionSource } from '../types/version-source.ts';
import { cut, EarlierRefusal, listed } from './refusal.ts';
import { storedObject } from './stored-json.ts';

const REASON_CHARACTERS = 60;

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

const UNDONE = 'undo';

const isNoneOrUndo = (reason: string | null) => reason === null || reason === UNDONE;
// A check's correction that was put back has the word for it where its category stood.
const isCategory = (reason: string | null) => reason !== null && reason !== '' && reason !== UNDONE;
const startsWith = (start: string) => (reason: string | null) => reason?.startsWith(start) === true;

// Every form an entry may have. One that is not here refuses the project: taken by a guess, a
// human's text could pass for a model's, and the program would write over it.
const FORMS: readonly HistoryForm[] = [
  { origin: 'translator', hasJob: true, isReason: isNoneOrUndo, making: 'model' },
  { origin: 'typography', hasJob: true, isReason: isNoneOrUndo, making: 'model' },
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
  { origin: 'bulk', hasJob: false, isReason: startsWith('replace: '), making: 'word' },
  { origin: 'bulk', hasJob: true, isReason: startsWith('instruction: '), making: 'instruction' },
  { origin: 'assistant', hasJob: false, isReason: startsWith('assistant #'), making: 'word' },
  { origin: 'assistant', hasJob: false, isReason: startsWith('undo #'), making: 'undo' },
];

const CHANGED_BY: Readonly<Record<Exclude<Making, 'undo'>, ChangedBy>> = {
  model: 'model',
  run: 'model',
  human: 'human',
  proposal: 'on_human_word',
  word: 'on_human_word',
};

/** Who wrote a text a line has had. */
type TextSource = Pick<VersionSource, 'changedBy' | 'modelId'>;

interface History {
  basisOfJob: ReadonlyMap<number, string | null>;
  modelOfAttempt: ReadonlyMap<string, string | null>;
  /** The texts each line has had so far, each with the source of its newest entry. */
  textsOfLine: Map<string, Map<string, TextSource>>;
  counts: SourcesOfHistory['counts'];
}

/** Who made each entry of the history, and by which model. */
export function sourcesOf(rows: EarlierRows): SourcesOfHistory {
  const history: History = {
    basisOfJob: new Map(rows.jobs.map((job) => [job.id, job.basis])),
    modelOfAttempt: new Map(rows.attempts.map(({ attemptId, model }) => [attemptId, model])),
    textsOfLine: new Map(),
    counts: { modelUnknown: 0, jobGone: 0, undoneToUnknown: 0 },
  };
  const unknownForms = new Map<string, number>();
  const sources: VersionSource[] = [];
  for (const entry of rows.revisions) {
    const form = FORMS.find((known) => isOfForm(entry, known));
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

function isOfForm(entry: EarlierRevision, form: HistoryForm): boolean {
  const hasJob = entry.jobId !== null;
  return form.origin === entry.origin && form.hasJob === hasJob && form.isReason(entry.reason);
}

function nameOfForm({ origin, jobId, reason }: EarlierRevision): string {
  const job = jobId === null ? 'without a job' : 'with a job';
  const why = reason === null ? 'no reason' : `the reason "${cut(reason, REASON_CHARACTERS)}"`;
  return `${origin} ${job} and ${why}`;
}

function sourceOf(entry: EarlierRevision, form: HistoryForm, history: History): VersionSource {
  const making = form.making === 'instruction' ? instructedBy(entry, history) : form.making;
  const source =
    making === 'undo'
      ? textPutBack(entry, history)
      : { changedBy: CHANGED_BY[making], modelId: modelOf(entry, history) };
  const texts = history.textsOfLine.get(entry.lineUid) ?? new Map<string, TextSource>();
  texts.set(entry.text, source);
  history.textsOfLine.set(entry.lineUid, texts);
  return { ...source, making, reason: reasonOf(entry) };
}

/** The run gives itself an instruction too, to shorten a line: the basis of its job says so. */
function instructedBy({ jobId }: EarlierRevision, { basisOfJob, counts }: History): 'run' | 'word' {
  const basis = jobId === null ? undefined : basisOfJob.get(jobId);
  if (jobId === null || basis === undefined) {
    counts.jobGone += 1;
    return 'word';
  }
  if (basis === null) {
    return 'word';
  }
  const { fit } = storedObject(basis, { table: 'app_jobs', column: 'basis', id: jobId });
  return fit === 'run' ? 'run' : 'word';
}

// An undone edit gives back a text the line had, and the text keeps who wrote it.
function textPutBack({ lineUid, text }: EarlierRevision, history: History): TextSource {
  const source = history.textsOfLine.get(lineUid)?.get(text);
  if (source === undefined) {
    history.counts.undoneToUnknown += 1;
    return { changedBy: 'on_human_word', modelId: null };
  }
  return source;
}

function modelOf({ jobId, attemptId }: EarlierRevision, history: History): string | null {
  if (jobId === null) {
    return null;
  }
  const model = attemptId === null ? null : (history.modelOfAttempt.get(attemptId) ?? null);
  if (model === null) {
    history.counts.modelUnknown += 1;
  }
  return model;
}

function reasonOf({ origin, reason }: EarlierRevision): string | null {
  if (origin === 'typography') {
    return origin;
  }
  return origin === 'qa' ? `check: ${reason}` : reason;
}
