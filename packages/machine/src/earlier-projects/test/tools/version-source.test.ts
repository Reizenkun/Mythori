import { describe, expect, test } from 'vitest';
import { sourcesOf } from '../../tools/version-source.ts';
import type { EarlierRevision } from '../../types/earlier.ts';
import { entryRow, projectRows, refusalFrom } from '../project-rows.ts';

const NO_JOB = { jobId: null, attemptId: null };
const WORD = { changedBy: 'on_human_word', making: 'word', modelId: null };
const JOIN = { ...WORD, making: 'join' };
const DOUBT = { ...WORD, making: 'doubt' };
const PROPOSAL = { changedBy: 'on_human_word', making: 'proposal', modelId: null };
const MODEL = { changedBy: 'model', making: 'model', modelId: 'model-a' };
const RUN = { changedBy: 'model', making: 'run', modelId: 'model-a' };
const HUMAN = { changedBy: 'human', making: 'human', modelId: null };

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
  const byJob = { origin: 'bulk', reason: 'instruction: 더 짧게', jobId: 9, attemptId: 'try-9' };
  const FORMS: { entry: Partial<EarlierRevision>; made: object }[] = [
    { entry: { origin: 'translator' }, made: MODEL },
    { entry: { origin: 'typography' }, made: { ...MODEL, reason: 'typography' } },
    { entry: { origin: 'qa', reason: 'length' }, made: { ...MODEL, reason: 'check: length' } },
    {
      entry: { origin: 'qa', reason: 'length', ...NO_JOB },
      made: { ...PROPOSAL, reason: 'check: length' },
    },
    { entry: { origin: 'translator', reason: 'conflict: job', ...NO_JOB }, made: PROPOSAL },
    { entry: { origin: 'user', ...NO_JOB }, made: HUMAN },
    { entry: { origin: 'user', reason: 'review: edit', ...NO_JOB }, made: HUMAN },
    { entry: { origin: 'user', reason: 'merge', ...NO_JOB }, made: JOIN },
    { entry: { origin: 'bulk', reason: 'replace: あ → い', ...NO_JOB }, made: WORD },
    { entry: byJob, made: { ...WORD, modelId: 'model-a' } },
    { entry: { ...byJob, jobId: 8, attemptId: 'try-8' }, made: RUN },
    { entry: { origin: 'assistant', reason: 'assistant #3: μικρό', ...NO_JOB }, made: WORD },
    { entry: { origin: 'assistant', reason: 'redo #3', ...NO_JOB }, made: WORD },
  ];

  test.each(FORMS)('%j', ({ entry, made }) => {
    const { sources, counts } = sourcesOfEntries(history(entry));
    expect(sources).toEqual([{ reason: entry.reason ?? null, ...made }]);
    expect(counts).toEqual({ modelUnknown: 0, jobGone: 0, undoneToUnknown: 0 });
  });

  test.each([
    ['is gone', 99],
    ['has no basis', 7],
  ])('takes an instruction whose job %s for a human one, and counts it', (_, jobId) => {
    const silent = { origin: 'bulk', reason: 'instruction: x', jobId, attemptId: 'try-9' };
    const { sources, counts } = sourcesOfEntries(history(silent));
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

describe('a text put back', () => {
  const edit = { origin: 'user', text: 'B', ...NO_JOB };
  const instruction = { origin: 'bulk', reason: 'instruction: x' };
  const TWO_MODELS = [
    { attemptId: 'try-7', model: 'model-a' },
    { attemptId: 'try-9', model: 'model-b' },
  ];

  // Each origin with its usual reason, what an entry with that reason is, and what a text put back
  // is when that entry is not found, where the two differ.
  const ORIGINS: { usual: Partial<EarlierRevision>; made: object; lost?: object }[] = [
    { usual: { origin: 'user', ...NO_JOB }, made: HUMAN },
    { usual: { origin: 'assistant', reason: 'assistant #1', ...NO_JOB }, made: WORD },
    { usual: { origin: 'bulk', reason: 'replace: a', ...NO_JOB }, made: WORD },
    { usual: { ...instruction, jobId: 9 }, made: WORD },
    { usual: { ...instruction, jobId: 8 }, made: RUN, lost: WORD },
    { usual: { origin: 'qa', reason: 'length', ...NO_JOB }, made: PROPOSAL },
    { usual: { origin: 'translator', reason: 'conflict: job', ...NO_JOB }, made: PROPOSAL },
    { usual: { origin: 'qa', reason: 'length' }, made: MODEL, lost: DOUBT },
    { usual: { origin: 'translator' }, made: MODEL, lost: DOUBT },
    { usual: { origin: 'typography' }, made: MODEL, lost: DOUBT },
  ];
  const PUT_BACK = ORIGINS.flatMap(({ usual, made, lost = made }) =>
    ['undo', 'unmerge'].map((reason) => {
      const written = { ...usual, text: 'A' };
      return { written, back: { ...written, attemptId: null, reason }, made, lost };
    }),
  );

  test.each(PUT_BACK)('as $back is what it was as $written', ({ written, back, made }) => {
    const { sources, counts } = sourcesOfEntries(history(written, edit, back));
    const modelId = written.jobId === null ? null : 'model-a';
    expect(sources[2]).toMatchObject({ ...made, modelId });
    expect(counts).toEqual({ modelUnknown: 0, jobGone: 0, undoneToUnknown: 0 });
  });

  test.each(PUT_BACK)("as $back is never a model's with no such entry before it", (row) => {
    const { sources, counts } = sourcesOfEntries(history(edit, row.back));
    expect(sources[1]).toMatchObject(row.lost);
    const modelUnknown = row.written.jobId === null ? 0 : 1;
    expect(counts).toEqual({ modelUnknown, jobGone: 0, undoneToUnknown: 1 });
  });

  test('keeps its own reason, and is no finding of a check', () => {
    const { sources } = sourcesOfEntries(history({ origin: 'qa', reason: 'undo' }));
    expect(sources[0]?.reason).toBe('undo');
  });

  test('has the model of its own job when two jobs wrote it', () => {
    const first = { jobId: 7, attemptId: 'try-7', text: 'A' };
    const second = { jobId: 9, attemptId: 'try-9', text: 'A' };
    const undo = { attemptId: null, reason: 'undo', text: 'A' };
    const revisions = history(first, second, edit, { ...undo, jobId: 7 }, { ...undo, jobId: 9 });
    const { sources } = sourcesOf(projectRows({ revisions, attempts: TWO_MODELS }));
    expect(sources.slice(3).map((source) => source.modelId)).toEqual(['model-a', 'model-b']);
  });

  test('is not taken from an entry of another job or another origin', () => {
    const others = [{ jobId: 9, text: 'A' }, { origin: 'typography', text: 'A' }, edit];
    const undo = { attemptId: null, reason: 'undo', text: 'A' };
    const { sources, counts } = sourcesOfEntries(history(...others, undo));
    expect(sources[3]).toMatchObject(DOUBT);
    expect(counts).toEqual({ modelUnknown: 1, jobGone: 0, undoneToUnknown: 1 });
  });

  test("is not a model's when a human wrote it and the model another text", () => {
    const human = { ...edit, text: 'A' };
    const undo = { attemptId: null, reason: 'undo', text: 'A' };
    const { sources, counts } = sourcesOfEntries(
      history({ text: 'M' }, human, { ...edit, reason: 'review: edit' }, undo, edit, undo),
    );
    expect(sources[3]).toMatchObject(DOUBT);
    expect(sources[5]).toMatchObject(DOUBT);
    expect(counts.undoneToUnknown).toBe(1);
  });

  test('has the model its own attempt names before the one of the entry it is from', () => {
    const back = { reason: 'unmerge', text: 'A', attemptId: 'try-9' };
    const revisions = history({ text: 'A' }, edit, back);
    const { sources } = sourcesOf(projectRows({ revisions, attempts: TWO_MODELS }));
    expect(sources[2]?.modelId).toBe('model-b');
  });

  test("is a human's again when he takes back a proposal he had accepted", () => {
    const human = { origin: 'user', text: 'A', ...NO_JOB };
    const accepted = { origin: 'qa', reason: 'length', text: 'B', ...NO_JOB };
    const { sources } = sourcesOfEntries(history(human, accepted, { ...human, reason: 'undo' }));
    expect(sources[2]).toMatchObject(HUMAN);
  });

  test("keeps a model's text a model's when the assistant had given it back before", () => {
    const byAssistant = { origin: 'assistant', ...NO_JOB };
    const { sources } = sourcesOfEntries(
      history(
        { text: 'A' },
        { ...byAssistant, text: 'B', reason: 'assistant #3' },
        { ...byAssistant, text: 'A', reason: 'undo #3' },
        { ...edit, text: 'C' },
        { ...byAssistant, text: 'A', reason: 'undo' },
      ),
    );
    expect(sources[4]).toMatchObject({ changedBy: 'model', modelId: 'model-a' });
  });

  describe('when a join is undone', () => {
    const join = { origin: 'user', reason: 'merge', ...NO_JOB };

    test("is the model's it was before the join", () => {
      const back = { attemptId: null, reason: 'unmerge', text: 'A' };
      const { sources } = sourcesOfEntries(history({ text: 'A' }, { ...join, text: 'AB' }, back));
      expect(sources).toEqual([
        { ...MODEL, reason: null },
        { ...JOIN, reason: 'merge' },
        { ...MODEL, reason: 'unmerge' },
      ]);
    });

    test("is not the join's, though the join has the same text", () => {
      const human = { origin: 'user', text: 'A', ...NO_JOB };
      const joined = { ...join, text: 'A' };
      const { sources } = sourcesOfEntries(
        history(human, joined, { ...human, reason: 'unmerge' }, { ...human, reason: 'undo' }),
      );
      expect(sources[2]).toMatchObject(HUMAN);
    });

    test("is the join's when a later decision on the joined text is undone", () => {
      const joined = { ...join, text: 'AB' };
      const { sources } = sourcesOfEntries(history(joined, edit, { ...joined, reason: 'undo' }));
      expect(sources[2]).toMatchObject(JOIN);
    });
  });
});

describe('an edit the assistant undid', () => {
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
    { origin: 'user' },
    { origin: 'user', reason: 'merge' },
    { origin: 'user', reason: 'undo' },
    { origin: 'user', reason: 'review: manual', ...NO_JOB },
    { origin: 'bulk', reason: 'instruction: x', ...NO_JOB },
    { origin: 'bulk', reason: 'replace: a → b' },
    { origin: 'bulk', ...NO_JOB },
    { origin: 'assistant', reason: 'assistant #3' },
    { origin: 'assistant', reason: 'undo' },
    { origin: 'typography', reason: 'unmerge', ...NO_JOB },
    { origin: 'import', reason: 'reimport match', ...NO_JOB },
    { origin: 'import', reason: 'undo', ...NO_JOB },
  ];

  test.each(UNKNOWN)('%j', (entry) => {
    const { reason } = refusalFrom(() => sourcesOfEntries(history(entry)));
    expect(reason).toBe('unknown_history_form');
  });

  const NAMED: { entry: Partial<EarlierRevision>; name: string }[] = [
    { entry: { origin: 'import' }, name: 'import with a job and no reason' },
    {
      entry: { origin: 'typography', reason: 'undo', ...NO_JOB },
      name: 'typography without a job and the reason "undo"',
    },
    {
      entry: { origin: 'bulk', reason: 'instruction: СЕКРЕТ', ...NO_JOB },
      name: 'bulk without a job and a reason that starts with "instruction: "',
    },
    {
      entry: { origin: 'bulk', reason: 'replace: СЕКРЕТ → СЕКРЕТ' },
      name: 'bulk with a job and a reason that starts with "replace: "',
    },
    {
      entry: { origin: 'user', reason: 'СЕКРЕТ', ...NO_JOB },
      name: 'user without a job and another reason',
    },
    { entry: { origin: 'СЕКРЕТ' }, name: 'another origin with a job and no reason' },
  ];

  test.each(NAMED)('is named as $name, and nothing of the file is shown', ({ entry, name }) => {
    const { message } = refusalFrom(() => sourcesOfEntries(history(entry, {}, entry)));
    expect(message).toContain(`(${name}: 2)`);
    expect(message).not.toContain('СЕКРЕТ');
  });

  test('is named in a short sentence, however long its words are', () => {
    const long = { origin: 'я'.repeat(100_000), reason: 'ж'.repeat(100_000) };
    const { message } = refusalFrom(() => sourcesOfEntries(history(long)));
    expect(message.length).toBeLessThan(300);
  });
});
