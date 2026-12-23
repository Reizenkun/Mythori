import { describe, expect, test } from 'vitest';
import { sourcesOf } from '../../tools/version-source.ts';
import type { EarlierRevision } from '../../types/earlier.ts';
import { entryRow, projectRows, refusalFrom } from '../project-rows.ts';

const NO_JOB = { jobId: null, attemptId: null };
const WORD = { changedBy: 'on_human_word', making: 'word' };
const PROPOSAL = { changedBy: 'on_human_word', making: 'proposal' };
const MODEL = { changedBy: 'model', making: 'model', modelId: 'model-a' };
const HUMAN = { changedBy: 'human', making: 'human' };

const JOBS = [
  { id: 7, basis: null },
  { id: 8, basis: '{"instruction":"b1","propose":"length","fit":"run"}' },
  { id: 9, basis: '{"instruction":"b2"}' },
];

function sourcesOfEntries(revisions: EarlierRevision[]) {
  const attempts = ['7', '8', '9'].map((id) => ({ attemptId: `try-${id}`, model: 'model-a' }));
  return sourcesOf(projectRows({ revisions, jobs: JOBS, attempts }));
}

/** The entries of one line, in order, each with an id of its own. */
function history(...changes: Partial<EarlierRevision>[]): EarlierRevision[] {
  return changes.map((change, index) => entryRow({ id: index + 1, ...change }));
}

describe('who made an entry', () => {
  const instruction = 'instruction: 더 짧게';
  const FORMS: { entry: Partial<EarlierRevision>; made: object }[] = [
    { entry: { origin: 'translator' }, made: { ...MODEL, reason: null } },
    { entry: { origin: 'translator', reason: 'undo' }, made: { ...MODEL, reason: 'undo' } },
    { entry: { origin: 'typography' }, made: { ...MODEL, reason: 'typography' } },
    { entry: { origin: 'typography', reason: 'undo' }, made: { ...MODEL, reason: 'typography' } },
    { entry: { origin: 'qa', reason: 'length' }, made: { ...MODEL, reason: 'check: length' } },
    {
      entry: { origin: 'qa', reason: 'length', ...NO_JOB },
      made: { ...PROPOSAL, modelId: null, reason: 'check: length' },
    },
    {
      entry: { origin: 'translator', reason: 'conflict: job', ...NO_JOB },
      made: { ...PROPOSAL, modelId: null, reason: 'conflict: job' },
    },
    { entry: { origin: 'user', ...NO_JOB }, made: { ...HUMAN, modelId: null, reason: null } },
    {
      entry: { origin: 'user', reason: 'review: edit', ...NO_JOB },
      made: { ...HUMAN, modelId: null, reason: 'review: edit' },
    },
    {
      entry: { origin: 'bulk', reason: 'replace: あ → い', ...NO_JOB },
      made: { ...WORD, modelId: null, reason: 'replace: あ → い' },
    },
    {
      entry: { origin: 'bulk', reason: instruction, jobId: 9, attemptId: 'try-9' },
      made: { ...WORD, modelId: 'model-a', reason: instruction },
    },
    {
      entry: { origin: 'bulk', reason: instruction, jobId: 7 },
      made: { ...WORD, modelId: 'model-a', reason: instruction },
    },
    {
      entry: { origin: 'bulk', reason: instruction, jobId: 8, attemptId: 'try-8' },
      made: { changedBy: 'model', making: 'run', modelId: 'model-a', reason: instruction },
    },
    {
      entry: { origin: 'assistant', reason: 'assistant #3: μικρό', ...NO_JOB },
      made: { ...WORD, modelId: null, reason: 'assistant #3: μικρό' },
    },
  ];

  test.each(FORMS)('%j', ({ entry, made }) => {
    const { sources, counts } = sourcesOfEntries(history(entry));
    expect(sources).toEqual([made]);
    expect(counts).toEqual({ modelUnknown: 0, jobGone: 0, undoneToUnknown: 0 });
  });

  test('takes an instruction whose job is gone for a human one, and counts it', () => {
    const gone = { origin: 'bulk', reason: 'instruction: x', jobId: 99, attemptId: 'try-9' };
    const { sources, counts } = sourcesOfEntries(history(gone));
    expect(sources).toEqual([{ ...WORD, modelId: 'model-a', reason: 'instruction: x' }]);
    expect(counts.jobGone).toBe(1);
  });

  test("keeps a translator's text a model's when its job is gone", () => {
    const { sources, counts } = sourcesOfEntries(history({ jobId: 99 }));
    expect(sources).toEqual([{ ...MODEL, reason: null }]);
    expect(counts.jobGone).toBe(0);
  });

  test('counts the entries of a job whose model the file does not name', () => {
    const revisions = history(
      { attemptId: 'gone' },
      { attemptId: null, reason: 'undo' },
      { attemptId: 'nameless' },
      { origin: 'user', ...NO_JOB },
    );
    const attempts = [{ attemptId: 'nameless', model: null }];
    const { sources, counts } = sourcesOf(projectRows({ revisions, attempts }));
    expect(sources.map((source) => source.modelId)).toEqual([null, null, null, null]);
    expect(counts.modelUnknown).toBe(3);
  });

  test('refuses a basis that is no object of JSON, and shows nothing of it', () => {
    const revisions = history({ origin: 'bulk', reason: 'instruction: x' });
    for (const basis of ['{"fit": кратко', '["run"]']) {
      const rows = projectRows({ revisions, jobs: [{ id: 7, basis }] });
      const { reason, message } = refusalFrom(() => sourcesOf(rows));
      expect(reason).toBe('not_this_format');
      expect(message).toContain('the column basis of the table app_jobs');
      expect(message).toContain('in the row 7');
      expect(message).not.toMatch(/кратко|"run"/);
    }
  });
});

describe('an edit undone', () => {
  const edit = { origin: 'assistant', reason: 'assistant #3', text: 'B', ...NO_JOB };
  const undo = { origin: 'assistant', reason: 'undo #3', text: 'A', ...NO_JOB };

  const PUT_BACK: { of: string; first: Partial<EarlierRevision>; made: object }[] = [
    { of: 'a model', first: {}, made: { changedBy: 'model', modelId: 'model-a' } },
    {
      of: 'the run',
      first: { origin: 'bulk', reason: 'instruction: x', jobId: 8 },
      made: { changedBy: 'model', modelId: 'model-a' },
    },
    {
      of: 'a human',
      first: { origin: 'user', ...NO_JOB },
      made: { changedBy: 'human', modelId: null },
    },
    {
      of: "a human's word",
      first: { origin: 'qa', reason: 'length', ...NO_JOB },
      made: { changedBy: 'on_human_word', modelId: null },
    },
  ];

  test.each(PUT_BACK)('gives the text back to $of', ({ first, made }) => {
    const { sources, counts } = sourcesOfEntries(history({ ...first, text: 'A' }, edit, undo));
    expect(sources[2]).toEqual({ ...made, making: 'undo', reason: 'undo #3' });
    expect(counts.undoneToUnknown).toBe(0);
  });

  test('takes the nearest of two earlier entries with the text', () => {
    const human = { origin: 'user', text: 'A', ...NO_JOB };
    const near = sourcesOfEntries(history({ text: 'A' }, human, edit, undo));
    expect(near.sources[3]?.changedBy).toBe('human');
    const far = sourcesOfEntries(history(human, { text: 'A' }, edit, undo));
    expect(far.sources[3]?.changedBy).toBe('model');
  });

  test('is itself an earlier entry of a later one', () => {
    const { sources } = sourcesOfEntries(history({ text: 'A' }, edit, undo, edit, undo));
    expect(sources[4]).toMatchObject({ changedBy: 'model', modelId: 'model-a' });
  });

  test("is a human's word, and counted, when the line never had the text", () => {
    const revisions = history({ lineUid: 'l2', text: 'A' }, { text: 'C' }, edit, undo);
    const { sources, counts } = sourcesOfEntries(revisions);
    expect(sources[3]).toMatchObject({ changedBy: 'on_human_word', modelId: null });
    expect(counts.undoneToUnknown).toBe(1);
  });
});

describe('a form nobody has said the meaning of', () => {
  const UNKNOWN: Partial<EarlierRevision>[] = [
    { origin: 'import' },
    { origin: 'translator', reason: 'merge' },
    { origin: 'translator', ...NO_JOB },
    { origin: 'typography', ...NO_JOB },
    { origin: 'typography', reason: 'merge' },
    { origin: 'qa' },
    { origin: 'qa', reason: '' },
    { origin: 'qa', reason: 'undo' },
    { origin: 'user' },
    { origin: 'user', reason: 'merge', ...NO_JOB },
    { origin: 'bulk', reason: 'instruction: x', ...NO_JOB },
    { origin: 'bulk', reason: 'replace: a → b' },
    { origin: 'bulk', ...NO_JOB },
    { origin: 'assistant', reason: 'assistant #3' },
    { origin: 'assistant', reason: 'redo #3', ...NO_JOB },
  ];

  test.each(UNKNOWN)('%j', (entry) => {
    const { reason } = refusalFrom(() => sourcesOfEntries(history(entry)));
    expect(reason).toBe('unknown_history_form');
  });

  test('is named with the number of its entries, and a long reason is cut', () => {
    const redo = { origin: 'assistant', reason: 'redo #3', ...NO_JOB };
    const long = { origin: 'user', reason: 'я'.repeat(100), ...NO_JOB };
    const { message } = refusalFrom(() => sourcesOfEntries(history(redo, {}, redo, long)));
    expect(message).toContain('assistant without a job and the reason "redo #3": 2');
    expect(message).toContain(`user without a job and the reason "${'я'.repeat(60)}…": 1`);
    expect(message).not.toContain('translator');
  });
});
