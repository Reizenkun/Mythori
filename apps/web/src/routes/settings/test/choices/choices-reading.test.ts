import { describe, expect, test } from 'vitest';
import { createChoices } from '../../tools/choices.svelte.ts';
import type { ChoiceAction, FieldChoice } from '../../types/choices.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { fiveChoices, heldChoiceDoors } from '../fakes/model-choices.ts';
import { settle } from '../fakes/on-screen.ts';
import { FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';
import { watched } from '../fakes/watched.ts';

const TIMEOUT = failed({ kind: 'timeout' });
const UNREACHABLE = failed({ kind: 'unreachable' });
const UNREADABLE = failed({ kind: 'unreadable', httpStatus: 200 });
const REFUSED = refused(422, 'request.invalid');
const NOT_SENT = failed({ kind: 'no_backend', failure: { code: 'stopped', detail: '' } });

const LARGE = { id: 'large', name: 'Large' };
const SMALL = { id: 'small', name: null };
const THIRD = { id: 'third', name: null };

const STORED: FieldChoice = {
  field: 'strong',
  serviceId: FIRST_ID,
  modelId: LARGE.id,
  params: { temperature: 0.4 },
};
// The backend's settings of a saved model may be others than the page sent.
const SAVED: FieldChoice = { ...STORED, modelId: SMALL.id, params: { callsAtOnce: 3 } };
const CLEARED: FieldChoice = { field: 'strong', serviceId: null, modelId: null, params: {} };
// A choice of a second field that only a reading can bring.
const ELSEWHERE: FieldChoice = {
  field: 'junior',
  serviceId: SECOND_ID,
  modelId: 'elsewhere',
  params: {},
};

const ACTIONS: { action: ChoiceAction; aim: FieldChoice }[] = [
  { action: 'save', aim: SAVED },
  { action: 'clear', aim: CLEARED },
];
// What the editor holds when an action of these tests is sent.
const PICKED = { serviceId: FIRST_ID, modelId: SMALL.id };

function rows(...chosen: FieldChoice[]) {
  return { step: 'ready', choices: fiveChoices(...chosen) };
}

// The strong model's editor with the models there and another one than the stored picked.
async function editing() {
  const held = heldChoiceDoors();
  const choices = createChoices(held.doors);
  choices.load();
  await held.lists.give(0, ok(fiveChoices(STORED)));
  choices.open('strong');
  await held.models.give(0, ok([LARGE, SMALL, THIRD]));
  choices.pickModel(SMALL.id);
  return { ...held, choices };
}

// The action sent, and this end of it instead of an answer: the choices are being read again.
async function lost(action: ChoiceAction, failure = TIMEOUT) {
  const all = await editing();
  all.choices[action]();
  await all.sets.give(0, failure);
  expect(all.lists.asked).toHaveLength(2);
  return all;
}

// The same with the reading failed too.
async function inDoubt(action: ChoiceAction) {
  const all = await lost(action);
  await all.lists.give(1, UNREACHABLE);
  return all;
}

describe.each(ACTIONS)('a lost $action', ({ action, aim }) => {
  test('that the rows show as carried out closes the editor', async () => {
    const { choices, lists } = await lost(action);

    await lists.give(1, ok(fiveChoices(aim, ELSEWHERE)));

    expect(choices.state).toEqual(rows(aim, ELSEWHERE));
    expect(choices.editing).toBeNull();
    expect(choices.stale).toBeNull();
    expect(lists.asked).toHaveLength(2);
  });

  test('that the rows do not show keeps the editor, in doubt, and the first failure', async () => {
    const { choices, lists } = await lost(action);

    await lists.give(1, ok(fiveChoices(STORED, ELSEWHERE)));

    expect(choices.state).toEqual(rows(STORED, ELSEWHERE));
    expect(choices.editing).toMatchObject({
      modelId: SMALL.id,
      sending: null,
      trouble: { action, trouble: TIMEOUT, isInDoubt: true },
    });
  });

  test('stays in doubt when the rows did not come either', async () => {
    const { choices } = await inDoubt(action);

    expect(choices.editing).toMatchObject({
      sending: null,
      trouble: { action, trouble: TIMEOUT, isInDoubt: true },
    });
    expect(choices.stale).toEqual(UNREACHABLE);
    expect(choices.isReading).toBe(false);
    expect(choices.state).toEqual(rows(STORED));
  });

  test('in doubt ends well with the first rows that show it', async () => {
    const { choices, lists } = await inDoubt(action);

    choices.reread();
    await lists.give(2, ok(fiveChoices(aim)));

    expect(choices.editing).toBeNull();
    expect(choices.state).toEqual(rows(aim));
  });

  test('in doubt stays so over rows without it, and what later rows settled does not come back', async () => {
    const { choices, lists } = await inDoubt(action);

    choices.reread();
    await lists.give(2, ok(fiveChoices(STORED)));
    expect(choices.stale).toBeNull();
    expect(choices.editing?.trouble).toEqual({
      action,
      trouble: TIMEOUT,
      isInDoubt: true,
      picked: PICKED,
    });
    expect(choices.editing?.modelId).toBe(SMALL.id);
    choices.reread();
    await lists.give(3, ok(fiveChoices(aim)));
    expect(choices.editing).toBeNull();
    choices.reread();
    await lists.give(4, UNREACHABLE);

    expect(choices.editing).toBeNull();
  });

  test('in doubt that the rows show leaves the editor open for a model picked since', async () => {
    const { choices, lists } = await inDoubt(action);
    choices.pickModel(THIRD.id);

    choices.reread();
    await lists.give(2, ok(fiveChoices(aim)));

    expect(choices.editing).toMatchObject({ ...PICKED, modelId: THIRD.id, trouble: null });
    expect(choices.state).toEqual(rows(aim));
  });

  test.each([
    { name: 'the model of before', modelId: LARGE.id },
    { name: 'by chance the model picked since', modelId: THIRD.id },
  ])('in doubt stays so when the rows hold $name', async ({ modelId }) => {
    const { choices, lists } = await inDoubt(action);
    choices.pickModel(THIRD.id);

    choices.reread();
    await lists.give(2, ok(fiveChoices({ ...STORED, modelId })));

    expect(choices.editing).toMatchObject({
      modelId: THIRD.id,
      trouble: { action, isInDoubt: true, picked: PICKED },
    });
  });

  test('in doubt outlives its service, until the rows show it', async () => {
    const { choices, lists } = await inDoubt(action);

    choices.dropService();
    expect(choices.editing).toMatchObject({
      serviceId: null,
      modelId: null,
      trouble: { action, isInDoubt: true },
    });
    choices.reread();
    await lists.give(2, ok(fiveChoices(aim)));

    expect(choices.editing).toMatchObject({ serviceId: null, modelId: null, trouble: null });
  });

  test('stays in doubt while the rows still do not come', async () => {
    const { choices, lists } = await inDoubt(action);

    choices.reread();
    await lists.give(2, TIMEOUT);

    expect(choices.editing?.trouble?.isInDoubt).toBe(true);
  });

  test('is not read after when it was refused', async () => {
    const { choices, lists, sets } = await editing();
    choices[action]();

    await sets.give(0, REFUSED);

    expect(choices.editing?.trouble).toEqual({
      action,
      trouble: REFUSED,
      isInDoubt: false,
      picked: PICKED,
    });
    expect(lists.asked).toHaveLength(1);
  });

  test('that was never sent is not in doubt, and nothing is read', async () => {
    const { choices, lists, sets } = await editing();
    choices[action]();

    await sets.give(0, NOT_SENT);

    expect(choices.editing).toMatchObject({
      sending: null,
      trouble: { action, trouble: NOT_SENT, isInDoubt: false },
    });
    expect(choices.stale).toBeNull();
    expect(lists.asked).toHaveLength(1);
  });
});

test('a lost save of a model the other service has too stays in doubt over the rows of before', async () => {
  const { choices, lists, models, sets } = await editing();
  choices.pickService(SECOND_ID);
  await models.give(1, ok([LARGE]));
  choices.pickModel(LARGE.id);
  choices.save();
  await sets.give(0, TIMEOUT);

  await lists.give(1, ok(fiveChoices(STORED)));

  expect(choices.editing).toMatchObject({
    serviceId: SECOND_ID,
    trouble: { action: 'save', isInDoubt: true },
  });
});

test('a lost save of the stored model is in doubt too when the rows did not come', async () => {
  const { choices, lists, sets } = await editing();
  choices.pickModel(LARGE.id);
  choices.save();
  await sets.give(0, TIMEOUT);

  await lists.give(1, UNREACHABLE);

  expect(choices.editing?.trouble).toEqual({
    action: 'save',
    trouble: TIMEOUT,
    isInDoubt: true,
    picked: { serviceId: FIRST_ID, modelId: LARGE.id },
  });
});

test('a refused save stays refused whatever the rows show later', async () => {
  const { choices, lists, sets } = await editing();
  choices.save();
  await sets.give(0, REFUSED);

  choices.reread();
  await lists.give(1, ok(fiveChoices(SAVED)));

  expect(choices.state).toEqual(rows(SAVED));
  expect(choices.editing?.trouble).toEqual({
    action: 'save',
    trouble: REFUSED,
    isInDoubt: false,
    picked: PICKED,
  });
});

describe('a save with an answer that cannot be read', () => {
  test('stays in doubt over the rows of before', async () => {
    const { choices, lists } = await lost('save', UNREADABLE);

    await lists.give(1, ok(fiveChoices(STORED)));

    expect(choices.editing?.trouble).toEqual({
      action: 'save',
      trouble: UNREADABLE,
      isInDoubt: true,
      picked: PICKED,
    });
  });

  test('is carried out by the rows that show it', async () => {
    const { choices, lists } = await lost('save', UNREADABLE);

    await lists.give(1, ok(fiveChoices(SAVED)));

    expect(choices.editing).toBeNull();
  });
});

test('rows that may be old are read again after a save that ended well', async () => {
  const { choices, lists, sets } = await inDoubt('save');
  expect(choices.stale).toEqual(UNREACHABLE);
  const saving = watched(choices.save());

  await sets.give(1, ok(SAVED));
  expect(saving.isSettled).toBe(true);
  expect(choices.editing).toBeNull();
  expect(choices.isReading).toBe(true);
  expect(lists.asked).toHaveLength(3);
  await lists.give(2, ok(fiveChoices(SAVED, ELSEWHERE)));

  expect(choices.stale).toBeNull();
  expect(choices.state).toEqual(rows(SAVED, ELSEWHERE));
  expect(lists.asked).toHaveLength(3);
});

describe('reread()', () => {
  test('ends with the answer of its reading, and a second one meanwhile asks nothing', async () => {
    const { choices, lists } = await editing();

    const first = watched(choices.reread());
    await settle();
    expect(lists.asked).toHaveLength(2);
    expect(first.isSettled).toBe(false);
    expect(choices.isReading).toBe(true);
    choices.reread();
    await lists.give(1, ok(fiveChoices(STORED, ELSEWHERE)));

    expect(first.isSettled).toBe(true);
    expect(choices.isReading).toBe(false);
    expect(choices.state).toEqual(rows(STORED, ELSEWHERE));
    expect(lists.asked).toHaveLength(2);
  });

  test('that failed says so until a good one, and leaves the rows', async () => {
    const { choices, lists } = await editing();
    choices.reread();
    await lists.give(1, UNREACHABLE);
    expect(choices.stale).toEqual(UNREACHABLE);
    expect(choices.isReading).toBe(false);
    expect(choices.state).toEqual(rows(STORED));

    choices.reread();
    expect(choices.isReading).toBe(true);
    await lists.give(2, ok(fiveChoices(ELSEWHERE)));

    expect(choices.stale).toBeNull();
    expect(choices.state).toEqual(rows(ELSEWHERE));
  });

  test('asks nothing before the choices are there', async () => {
    const { doors, lists } = heldChoiceDoors();
    const choices = createChoices(doors);
    choices.load();

    choices.reread();
    expect(lists.asked).toHaveLength(1);
    expect(choices.isReading).toBe(false);
    await lists.give(0, TIMEOUT);
    choices.reread();

    expect(lists.asked).toHaveLength(1);
  });

  test('does not put an older list over a choice saved meanwhile', async () => {
    const { choices, lists, sets } = await editing();
    choices.reread();
    choices.save();
    await sets.give(0, ok(SAVED));

    await lists.give(1, ok(fiveChoices(STORED)));
    expect(lists.asked).toHaveLength(3);
    expect(choices.state).toEqual(rows(SAVED));
    await lists.give(2, ok(fiveChoices(SAVED, ELSEWHERE)));

    expect(choices.state).toEqual(rows(SAVED, ELSEWHERE));
  });

  test('sent before a lost save tells nothing of that save', async () => {
    const { choices, lists, sets } = await editing();
    choices.reread();
    choices.save();
    await sets.give(0, TIMEOUT);

    await lists.give(1, ok(fiveChoices(STORED)));
    expect(choices.editing?.sending).toBe('save');
    expect(lists.asked).toHaveLength(3);
    await lists.give(2, ok(fiveChoices(SAVED)));

    expect(choices.editing).toBeNull();
    expect(choices.state).toEqual(rows(SAVED));
  });
});

describe('stop()', () => {
  test('ends a reading, and nothing is read after it', async () => {
    const { choices, lists } = await editing();
    const asked = watched(choices.reread());

    choices.stop();
    await settle();
    expect(asked.isSettled).toBe(true);
    expect(choices.isReading).toBe(false);
    choices.reread();
    await lists.give(1, ok(fiveChoices(ELSEWHERE)));

    expect(choices.state).toEqual(rows(STORED));
    expect(choices.isReading).toBe(false);
    expect(lists.asked).toHaveLength(2);
  });

  test('ends a lost save that waits for the rows, and leaves all as it was', async () => {
    const { choices, lists, sets } = await editing();
    const saving = watched(choices.save());
    await sets.give(0, TIMEOUT);
    const before = choices.editing;

    choices.stop();
    await settle();
    expect(saving.isSettled).toBe(true);
    await lists.give(1, ok(fiveChoices(ELSEWHERE)));

    expect(choices.editing).toBe(before);
    expect(choices.state).toEqual(rows(STORED));
    expect(choices.stale).toBeNull();
    expect(lists.asked).toHaveLength(2);
    expect(sets.asked).toHaveLength(1);
  });
});
