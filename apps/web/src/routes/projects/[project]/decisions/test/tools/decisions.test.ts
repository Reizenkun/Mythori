// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test } from 'vitest';
import { fakeShell, removeFakeShell } from '../../../../../../lib/test/fakes/fake-shell.ts';
import { createDecisions } from '../../tools/decisions.svelte.ts';
import { windowDecisionsDoors } from '../../tools/decisions-doors.ts';
import { backend } from '../fakes/backend.ts';
import { genderRow, idOf, PROJECT_ID } from '../fakes/decisions.ts';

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
