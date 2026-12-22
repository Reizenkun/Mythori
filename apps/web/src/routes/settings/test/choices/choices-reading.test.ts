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

const LARGE = { id: 'large', name: 'Large' };
const SMALL = { id: 'small', name: null };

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
  await held.models.give(0, ok([LARGE, SMALL]));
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

  test('that the rows do not show keeps the editor and the first failure', async () => {
    const { choices, lists } = await lost(action);

    await lists.give(1, ok(fiveChoices(STORED, ELSEWHERE)));

    expect(choices.state).toEqual(rows(STORED, ELSEWHERE));
    expect(choices.editing).toMatchObject({
      modelId: SMALL.id,
      sending: null,
      trouble: { action, trouble: TIMEOUT, isInDoubt: false },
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

  test('in doubt is known as not carried out by the first rows without it', async () => {
    const { choices, lists } = await inDoubt(action);

    choices.reread();
    await lists.give(2, ok(fiveChoices(STORED)));

    expect(choices.editing?.trouble).toEqual({ action, trouble: TIMEOUT, isInDoubt: false });
    expect(choices.editing?.modelId).toBe(SMALL.id);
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

    expect(choices.editing?.trouble).toEqual({ action, trouble: REFUSED, isInDoubt: false });
    expect(lists.asked).toHaveLength(1);
  });
});

test('a lost save of a model the other service has too is not carried out by the rows of before', async () => {
  const { choices, lists, models, sets } = await editing();
  choices.pickService(SECOND_ID);
  await models.give(1, ok([LARGE]));
  choices.pickModel(LARGE.id);
  choices.save();
  await sets.give(0, TIMEOUT);

  await lists.give(1, ok(fiveChoices(STORED)));

  expect(choices.editing).toMatchObject({
    serviceId: SECOND_ID,
    trouble: { action: 'save', isInDoubt: false },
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
  });
});

describe('a save with an answer that cannot be read', () => {
  test('is not carried out by the rows of before', async () => {
    const { choices, lists } = await lost('save', UNREADABLE);

    await lists.give(1, ok(fiveChoices(STORED)));

    expect(choices.editing?.trouble).toEqual({
      action: 'save',
      trouble: UNREADABLE,
      isInDoubt: false,
    });
  });

  test('is carried out by the rows that show it', async () => {
    const { choices, lists } = await lost('save', UNREADABLE);

    await lists.give(1, ok(fiveChoices(SAVED)));

    expect(choices.editing).toBeNull();
  });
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
