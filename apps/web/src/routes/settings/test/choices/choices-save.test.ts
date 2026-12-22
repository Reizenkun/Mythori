import { describe, expect, test } from 'vitest';
import { createChoices } from '../../tools/choices.svelte.ts';
import type { ChoiceAction, FieldChoice } from '../../types/choices.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { fiveChoices, heldChoiceDoors } from '../fakes/model-choices.ts';
import { FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

const TIMEOUT = failed({ kind: 'timeout' });
const REFUSED = refused(422, 'request.invalid');
const BROKEN = refused(500, 'server.unexpected');
const NOT_SENT = failed({ kind: 'no_backend', failure: { code: 'stopped', detail: '' } });

const LARGE = { id: 'large', name: 'Large' };
const SMALL = { id: 'small', name: null };
const THIRD = { id: 'third', name: null };

const STORED: FieldChoice = {
  field: 'strong',
  serviceId: FIRST_ID,
  modelId: LARGE.id,
  params: { temperature: 0.4, callsAtOnce: 2 },
};
const CHANGED: FieldChoice = { ...STORED, modelId: SMALL.id, params: {} };
const CLEARED: FieldChoice = { field: 'strong', serviceId: null, modelId: null, params: {} };

// The strong model's editor open at its stored choice, the models not there yet.
async function opened() {
  const held = heldChoiceDoors();
  const choices = createChoices(held.doors);
  choices.load();
  await held.lists.give(0, ok(fiveChoices(STORED)));
  choices.open('strong');
  return { ...held, choices };
}

async function editing(models = [LARGE, SMALL]) {
  const all = await opened();
  await all.models.give(0, ok(models));
  return all;
}

describe('save()', () => {
  test('of a model that left the list is not made', async () => {
    const { choices, sets } = await editing([SMALL]);
    expect(choices.isUnlisted).toBe(true);
    expect(choices.canSave).toBe(false);

    choices.save();

    expect(sets.asked).toEqual([]);
    expect(choices.editing?.sending).toBeNull();
  });

  test('without a model is not made', async () => {
    const { choices, sets } = await editing();
    choices.pickModel(null);
    expect(choices.isUnlisted).toBe(false);
    expect(choices.canSave).toBe(false);

    choices.save();

    expect(sets.asked).toEqual([]);
  });

  test('of the stored model sends its settings back', async () => {
    const { choices, sets } = await editing();

    choices.save();

    expect(sets.asked).toEqual([STORED]);
  });

  test('of another model of the service sends no settings', async () => {
    const { choices, sets } = await editing();

    choices.pickModel(SMALL.id);
    choices.save();

    expect(sets.asked).toEqual([CHANGED]);
  });

  test('of a model with the stored id at another service sends no settings', async () => {
    const { choices, models, sets } = await editing();
    choices.pickService(SECOND_ID);
    await models.give(1, ok([LARGE]));

    choices.pickModel(LARGE.id);
    choices.save();

    expect(sets.asked).toEqual([{ ...STORED, serviceId: SECOND_ID, params: {} }]);
  });

  test('puts the stored choice in its row and closes the editor', async () => {
    const { choices, sets } = await editing();
    choices.pickModel(SMALL.id);
    choices.save();
    expect(choices.editing?.sending).toBe('save');
    expect(choices.canSave).toBe(false);
    const stored = { ...CHANGED, params: { temperature: 1 } };

    await sets.give(0, ok(stored));

    expect(choices.state).toEqual({ step: 'ready', choices: fiveChoices(stored) });
    expect(choices.editing).toBeNull();
  });

  test.each([
    { name: 'a refusal', trouble: REFUSED, readings: [], isInDoubt: false },
    { name: 'no answer', trouble: TIMEOUT, readings: [fiveChoices(STORED)], isInDoubt: true },
  ])('$name keeps the editor, and a second save drops the trouble', async (given) => {
    const { trouble, readings, isInDoubt } = given;
    const { choices, lists, sets } = await editing();
    choices.pickModel(SMALL.id);
    choices.filter('sm');
    choices.save();

    await sets.give(0, trouble);
    expect(lists.asked).toHaveLength(1 + readings.length);
    for (const reading of readings) {
      await lists.give(1, ok(reading));
    }
    expect(choices.editing).toMatchObject({
      serviceId: FIRST_ID,
      modelId: SMALL.id,
      filter: 'sm',
      sending: null,
      trouble: { action: 'save', trouble, isInDoubt },
    });
    expect(choices.state).toEqual({ step: 'ready', choices: fiveChoices(STORED) });

    choices.save();
    expect(choices.editing).toMatchObject({ sending: 'save', trouble: null });
    expect(sets.asked).toEqual([CHANGED, CHANGED]);
  });

  test('leaves its trouble until a service is picked', async () => {
    const { choices, sets } = await editing();
    choices.save();
    await sets.give(0, REFUSED);
    expect(choices.editing?.trouble?.trouble).toEqual(REFUSED);

    choices.pickService(SECOND_ID);

    expect(choices.editing?.trouble).toBeNull();
  });

  test('keeps its trouble when the picked service is dropped', async () => {
    const { choices, models, sets } = await editing();
    choices.filter('la');
    choices.save();
    await sets.give(0, REFUSED);

    choices.dropService();

    expect(choices.editing).toMatchObject({
      serviceId: null,
      modelId: null,
      filter: '',
      models: null,
      trouble: { action: 'save', trouble: REFUSED, isInDoubt: false },
    });
    expect(models.asked).toEqual([FIRST_ID]);
  });
});

describe('clear()', () => {
  test('sends neither a service nor a model nor settings, and empties the row', async () => {
    const { choices, sets } = await editing();

    choices.clear();
    expect(sets.asked).toEqual([CLEARED]);
    expect(choices.editing?.sending).toBe('clear');
    await sets.give(0, ok(CLEARED));

    expect(choices.state).toEqual({ step: 'ready', choices: fiveChoices() });
    expect(choices.editing).toBeNull();
  });

  test('that failed keeps the models that came while it was out', async () => {
    const { choices, lists, models, sets } = await opened();
    choices.clear();
    await sets.give(0, TIMEOUT);
    await models.give(0, ok([LARGE]));

    await lists.give(1, ok(fiveChoices(STORED)));

    expect(choices.editing).toMatchObject({
      models: { step: 'ready', models: [LARGE] },
      sending: null,
      trouble: { action: 'clear', trouble: TIMEOUT, isInDoubt: true },
    });
  });

  test('without an editor sends nothing', async () => {
    const { choices, sets } = await editing();
    choices.cancel();

    choices.clear();

    expect(sets.asked).toEqual([]);
  });
});

// The action sent with the small model picked, no answer to it, and rows after it that do not show it.
async function inDoubt(action: ChoiceAction) {
  const all = await editing([LARGE, SMALL, THIRD]);
  all.choices.pickModel(SMALL.id);
  all.choices[action]();
  await all.sets.give(0, TIMEOUT);
  await all.lists.give(1, ok(fiveChoices(STORED)));
  expect(all.choices.editing?.trouble?.isInDoubt).toBe(true);
  return all;
}

describe.each([
  { action: 'save', aim: CHANGED },
  { action: 'clear', aim: CLEARED },
] as const)('a $action in doubt', ({ action, aim }) => {
  test.each([
    { name: 'refused', answer: BROKEN },
    { name: 'never sent', answer: NOT_SENT },
  ])('stays so when a second one is $name, until the rows show it', async ({ answer }) => {
    const { choices, lists, sets } = await inDoubt(action);

    choices[action]();
    await sets.give(1, answer);
    expect(choices.editing?.trouble).toEqual({
      action,
      trouble: answer,
      isInDoubt: true,
      picked: { serviceId: FIRST_ID, modelId: SMALL.id },
    });
    expect(lists.asked).toHaveLength(2);
    choices.reread();
    await lists.give(2, ok(fiveChoices(aim)));

    expect(choices.editing).toBeNull();
    expect(choices.state).toEqual({ step: 'ready', choices: fiveChoices(aim) });
  });
});

describe.each([
  { first: 'save', second: 'clear' },
  { first: 'clear', second: 'save' },
] as const)('a $second after a $first in doubt', ({ first, second }) => {
  test.each([
    { name: 'refused', answer: BROKEN },
    { name: 'never sent', answer: NOT_SENT },
  ])('is told by itself when it is $name, and the choices are read again', async ({ answer }) => {
    const { choices, lists, sets } = await inDoubt(first);
    const trouble = {
      action: second,
      trouble: answer,
      isInDoubt: false,
      picked: { serviceId: FIRST_ID, modelId: SMALL.id },
    };

    choices[second]();
    await sets.give(1, answer);
    expect(choices.editing?.trouble).toEqual(trouble);
    expect(lists.asked).toHaveLength(3);
    await lists.give(2, TIMEOUT);

    expect(choices.stale).toEqual(TIMEOUT);
    expect(choices.editing?.trouble).toEqual(trouble);
  });
});

describe('a save in doubt', () => {
  test('gives way to a refused save of another model, also when the rows then show the first', async () => {
    const { choices, lists, sets } = await inDoubt('save');
    const trouble = {
      action: 'save',
      trouble: BROKEN,
      isInDoubt: false,
      picked: { serviceId: FIRST_ID, modelId: THIRD.id },
    };
    choices.pickModel(THIRD.id);

    choices.save();
    await sets.give(1, BROKEN);
    expect(choices.editing?.trouble).toEqual(trouble);
    expect(lists.asked).toHaveLength(3);
    await lists.give(2, ok(fiveChoices(CHANGED)));

    expect(choices.state).toEqual({ step: 'ready', choices: fiveChoices(CHANGED) });
    expect(choices.editing).toMatchObject({ modelId: THIRD.id, trouble });
  });

  test('gives way to a save of another model that got no answer either', async () => {
    const { choices, lists, sets } = await inDoubt('save');
    choices.pickModel(THIRD.id);

    choices.save();
    await sets.give(1, TIMEOUT);
    await lists.give(2, ok(fiveChoices(STORED)));

    expect(choices.editing?.trouble).toEqual({
      action: 'save',
      trouble: TIMEOUT,
      isInDoubt: true,
      picked: { serviceId: FIRST_ID, modelId: THIRD.id },
    });
  });
});

describe.each([
  { while: 'a save is out', sending: 'save', isLost: false },
  { while: 'the choices are read after a lost save', sending: 'save', isLost: true },
  { while: 'a clearing is out', sending: 'clear', isLost: false },
  { while: 'the choices are read after a lost clearing', sending: 'clear', isLost: true },
] as const)('while $while', ({ sending, isLost }) => {
  test.each([
    { name: 'open', act: 'open' },
    { name: 'pickService', act: 'pickService' },
    { name: 'dropService', act: 'dropService' },
    { name: 'pickModel', act: 'pickModel' },
    { name: 'filter', act: 'filter' },
    { name: 'reloadModels', act: 'reloadModels' },
    { name: 'save', act: 'save' },
    { name: 'clear', act: 'clear' },
    { name: 'cancel', act: 'cancel' },
  ] as const)('$name does nothing', async ({ act }) => {
    const { choices, lists, models, sets } = await editing();
    choices.pickModel(SMALL.id);
    choices[sending]();
    if (isLost) {
      await sets.give(0, TIMEOUT);
    }
    const before = choices.editing;
    expect(before?.sending).toBe(sending);
    const acts = {
      open: () => choices.open('junior'),
      pickService: () => choices.pickService(SECOND_ID),
      dropService: () => choices.dropService(),
      pickModel: () => choices.pickModel(LARGE.id),
      filter: () => choices.filter('large'),
      reloadModels: () => choices.reloadModels(),
      save: () => choices.save(),
      clear: () => choices.clear(),
      cancel: () => choices.cancel(),
    };

    acts[act]();

    expect(choices.editing).toBe(before);
    expect(models.asked).toHaveLength(1);
    expect(sets.asked).toHaveLength(1);
    expect(lists.asked).toHaveLength(isLost ? 2 : 1);
  });
});

describe('stop()', () => {
  test.each([
    { name: 'a saved choice', answer: ok(CHANGED) },
    { name: 'a refusal', answer: REFUSED },
  ])('$name after it leaves the state as it was', async ({ answer }) => {
    const { choices, sets } = await editing();
    choices.pickModel(SMALL.id);
    choices.save();
    const before = choices.editing;

    choices.stop();
    await sets.give(0, answer);

    expect(choices.editing).toBe(before);
    expect(choices.state).toEqual({ step: 'ready', choices: fiveChoices(STORED) });
  });

  test('nothing is sent after it', async () => {
    const { choices, models, sets } = await editing();
    const before = choices.editing;

    choices.stop();
    choices.save();
    choices.clear();
    choices.reloadModels();
    choices.pickService(SECOND_ID);

    expect(sets.asked).toEqual([]);
    expect(models.asked).toHaveLength(1);
    expect(choices.editing).toBe(before);
  });
});
