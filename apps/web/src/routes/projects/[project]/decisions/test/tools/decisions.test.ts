// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test } from 'vitest';
import { fakeShell, removeFakeShell } from '../../../../../../lib/test/fakes/fake-shell.ts';
import { createDecisions } from '../../tools/decisions.svelte.ts';
import { windowDecisionsDoors } from '../../tools/decisions-doors.ts';
import { backend, heldBack } from '../fakes/backend.ts';
import { formRow, genderRow, idOf, PROJECT_ID } from '../fakes/decisions.ts';

beforeEach(() => {
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
});

afterEach(() => {
  removeFakeShell();
});

test('an answer is what it was when it was given, whatever becomes of it while it is sent', async () => {
  const { answers } = backend({ rows: [genderRow(1), genderRow(2)] });
  const decisions = createDecisions(windowDecisionsDoors(PROJECT_ID));
  await decisions.load();
  const group = { question: 'character_gender', language: null, open: 2, lines: 6 } as const;
  decisions.open(group);
  await expect.poll(() => decisions.lists.size).toBe(1);
  const row = genderRow(1);
  const set = { gender: 'male' };

  const saving = decisions.answer(row, set);
  Object.assign(row, genderRow(2));
  set.gender = 'female';
  await saving;

  expect(answers()).toEqual([
    { id: idOf(1), body: { language: 'pt-BR', set: { gender: 'male' } } },
  ]);
  const [list] = decisions.lists.values();
  expect(list?.rows.map(({ id }) => id)).toEqual([genderRow(2).id]);
});

test('a title that misses one form more stays, whatever becomes of its row while it is sent', async () => {
  const { answers, routes, ownRows } = backend({ rows: [formRow(1)] });
  const decisions = createDecisions(windowDecisionsDoors(PROJECT_ID));
  await decisions.load();
  decisions.open({ question: 'term_form', language: 'pt-BR', open: 1, lines: 3 });
  await expect.poll(() => [...decisions.lists.values()][0]?.rows.length).toBe(1);
  // The list keeps what the page itself made of the answer.
  const { route } = heldBack(ownRows);
  routes.rows = route;
  const row = formRow(1);

  const saving = decisions.answer(row, { forms: { female: 'for her' } });
  row.term?.missingForms.splice(0, 1);
  await saving;

  expect(answers()).toHaveLength(1);
  const [list] = decisions.lists.values();
  expect(list?.rows.map(({ id }) => id)).toEqual([row.id]);
});
