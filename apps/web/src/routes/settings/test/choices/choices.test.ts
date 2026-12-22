import { describe, expect, test } from 'vitest';
import { createChoices } from '../../tools/choices.svelte.ts';
import type { FieldChoice, ModelOption } from '../../types/choices.ts';
import { failed, ok } from '../fakes/api-answers.ts';
import { fiveChoices, heldChoiceDoors } from '../fakes/model-choices.ts';
import { FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

const TIMEOUT = failed({ kind: 'timeout' });

const LARGE = { id: 'vendor/large', name: 'Grand Model' };
const SMALL = { id: 'vendor/small', name: 'Petit Model' };
const NAMELESS = { id: 'Other-One', name: null };
const MODELS = [LARGE, SMALL, NAMELESS];

const STORED: FieldChoice = {
  field: 'strong',
  serviceId: FIRST_ID,
  modelId: LARGE.id,
  params: { temperature: 0.4 },
};

function fresh() {
  const held = heldChoiceDoors();
  return { ...held, choices: createChoices(held.doors) };
}

// The five choices on the page, the strong model's one stored.
async function ready() {
  const all = fresh();
  all.choices.load();
  await all.lists.give(0, ok(fiveChoices(STORED)));
  return all;
}

// The strong model's editor with the models of its service there.
async function editing(models: ModelOption[] = MODELS) {
  const all = await ready();
  all.choices.open('strong');
  await all.models.give(0, ok(models));
  return all;
}

describe('the list', () => {
  test('is ready with its five rows', async () => {
    const { choices, lists } = fresh();
    expect(choices.state).toEqual({ step: 'loading' });
    expect(lists.asked).toHaveLength(0);

    choices.load();
    expect(choices.state).toEqual({ step: 'loading' });
    await lists.give(0, ok(fiveChoices(STORED)));

    expect(choices.state).toEqual({ step: 'ready', choices: fiveChoices(STORED) });
    expect(choices.editing).toBeNull();
  });

  test('that did not come is failed, and the next load asks again', async () => {
    const { choices, lists } = fresh();
    choices.load();
    await lists.give(0, TIMEOUT);
    expect(choices.state).toEqual({ step: 'failed', trouble: TIMEOUT });

    choices.load();
    expect(choices.state).toEqual({ step: 'loading' });
    await lists.give(1, ok(fiveChoices()));

    expect(choices.state).toEqual({ step: 'ready', choices: fiveChoices() });
  });

  test('is asked for once by two loads, and never again when it is ready', async () => {
    const { choices, lists } = fresh();
    choices.load();
    choices.load();
    expect(lists.asked).toHaveLength(1);

    await lists.give(0, ok(fiveChoices()));
    choices.load();

    expect(lists.asked).toHaveLength(1);
    expect(choices.state).toEqual({ step: 'ready', choices: fiveChoices() });
  });

  test.each([
    { name: 'a list', answer: ok(fiveChoices(STORED)) },
    { name: 'a failure', answer: TIMEOUT },
  ])('$name that comes after stop() changes nothing', async ({ answer }) => {
    const { choices, lists } = fresh();
    choices.load();

    choices.stop();
    await lists.give(0, answer);

    expect(choices.state).toEqual({ step: 'loading' });
  });

  test('is not asked for after stop()', async () => {
    const { choices, lists } = fresh();
    choices.load();
    await lists.give(0, TIMEOUT);

    choices.stop();
    choices.load();

    expect(lists.asked).toHaveLength(1);
  });
});

describe('the editor', () => {
  test('opens at the stored choice and asks for the models of its service', async () => {
    const { choices, models } = await ready();

    choices.open('strong');

    expect(models.asked).toEqual([FIRST_ID]);
    expect(choices.editing).toEqual({
      field: 'strong',
      serviceId: FIRST_ID,
      modelId: LARGE.id,
      filter: '',
      models: { step: 'loading' },
      sending: null,
      trouble: null,
    });
    expect(choices.shownModels).toEqual([]);
    expect(choices.canSave).toBe(false);
    expect(choices.isUnlisted).toBe(false);

    await models.give(0, ok(MODELS));
    expect(choices.editing?.models).toEqual({ step: 'ready', models: MODELS });
    expect(choices.shownModels).toEqual(MODELS);
    expect(choices.canSave).toBe(true);
  });

  test('of a field without a model asks for nothing', async () => {
    const { choices, models } = await ready();

    choices.open('junior');

    expect(models.asked).toEqual([]);
    expect(choices.editing).toMatchObject({ field: 'junior', serviceId: null, models: null });
    expect(choices.canSave).toBe(false);
  });

  test('does not open before the list is there, or after stop()', async () => {
    const { choices, lists, models } = fresh();
    choices.load();
    choices.open('strong');
    expect(choices.editing).toBeNull();
    await lists.give(0, ok(fiveChoices(STORED)));

    choices.stop();
    choices.open('strong');

    expect(choices.editing).toBeNull();
    expect(models.asked).toEqual([]);
  });

  test('goes to another field with the choice of that one and no filter', async () => {
    const { choices } = await editing();
    choices.filter('petit');

    choices.open('junior');

    expect(choices.editing).toMatchObject({
      field: 'junior',
      serviceId: null,
      modelId: null,
      filter: '',
    });
  });

  test('without the model and the filter once a service is picked', async () => {
    const { choices, models } = await editing();
    choices.filter('grand');

    choices.pickService(SECOND_ID);

    expect(models.asked).toEqual([FIRST_ID, SECOND_ID]);
    expect(choices.editing).toMatchObject({
      serviceId: SECOND_ID,
      modelId: null,
      filter: '',
      models: { step: 'loading' },
    });
  });

  test('keeps the filter typed while the models were on their way', async () => {
    const { choices, models } = await ready();
    choices.open('strong');
    choices.filter('petit');

    await models.give(0, ok(MODELS));

    expect(choices.editing?.filter).toBe('petit');
    expect(choices.shownModels).toEqual([LARGE, SMALL]);
  });

  test('keeps the newest list of a service picked twice', async () => {
    const { choices, models } = await ready();
    choices.open('junior');
    choices.pickService(FIRST_ID);
    choices.pickService(SECOND_ID);
    choices.pickService(FIRST_ID);
    expect(models.asked).toEqual([FIRST_ID, SECOND_ID, FIRST_ID]);

    await models.give(2, ok([LARGE, SMALL]));
    await models.give(1, ok([NAMELESS]));
    await models.give(0, ok([LARGE]));

    expect(choices.editing?.models).toEqual({ step: 'ready', models: [LARGE, SMALL] });
  });

  test('takes no models of a service that is no longer picked', async () => {
    const { choices, models } = await ready();
    choices.open('junior');
    choices.pickService(FIRST_ID);
    choices.pickService(null);

    await models.give(0, ok(MODELS));

    expect(choices.editing).toMatchObject({ serviceId: null, models: null });
  });

  test('that was cancelled does not come back with the models', async () => {
    const { choices, models } = await ready();
    choices.open('strong');
    choices.cancel();
    expect(choices.editing).toBeNull();

    await models.give(0, ok(MODELS));

    expect(choices.editing).toBeNull();
    expect(choices.shownModels).toEqual([]);
  });

  test('of a field opened again takes no models asked for before', async () => {
    const { choices, models } = await ready();
    choices.open('strong');
    choices.cancel();
    choices.open('junior');

    await models.give(0, ok(MODELS));

    expect(choices.editing).toMatchObject({ field: 'junior', models: null });
  });

  test('that was closed by clearing the choice does not come back with the models', async () => {
    const { choices, models, sets } = await ready();
    choices.open('strong');
    choices.clear();
    await sets.give(0, ok({ field: 'strong', serviceId: null, modelId: null, params: {} }));

    await models.give(0, ok(MODELS));

    expect(choices.editing).toBeNull();
  });

  test('asks for the models again after they did not come', async () => {
    const { choices, models } = await ready();
    choices.open('strong');
    await models.give(0, TIMEOUT);
    expect(choices.editing?.models).toEqual({ step: 'failed', trouble: TIMEOUT });
    expect(choices.isUnlisted).toBe(false);

    choices.reloadModels();
    expect(models.asked).toEqual([FIRST_ID, FIRST_ID]);
    expect(choices.editing).toMatchObject({ modelId: LARGE.id, models: { step: 'loading' } });
    await models.give(1, ok(MODELS));

    expect(choices.editing?.models).toEqual({ step: 'ready', models: MODELS });
  });

  test('asks for no models again while no service is picked', async () => {
    const { choices, models } = await ready();
    choices.open('junior');

    choices.reloadModels();

    expect(models.asked).toEqual([]);
    expect(choices.editing?.models).toBeNull();
  });

  test('takes no models after stop()', async () => {
    const { choices, models } = await ready();
    choices.open('strong');

    choices.stop();
    await models.give(0, ok(MODELS));

    expect(choices.editing?.models).toEqual({ step: 'loading' });
  });
});

describe('the filter', () => {
  test.each([
    { name: 'a part of an id', filter: 'OTHER', shown: [NAMELESS] },
    { name: 'a part of a name', filter: 'pETIT', shown: [SMALL] },
    { name: 'a part of two', filter: 'model', shown: [LARGE, SMALL] },
    { name: 'a blank after it', filter: 'large ', shown: [LARGE] },
    { name: 'a blank before it', filter: ' LARGE', shown: [LARGE] },
    { name: 'signs of a pattern', filter: '.*(', shown: [] },
    { name: 'blanks alone', filter: '  ', shown: MODELS },
  ])('$name', async ({ filter, shown }) => {
    const { choices } = await editing();
    choices.pickModel(null);

    choices.filter(filter);

    expect(choices.editing?.filter).toBe(filter);
    expect(choices.shownModels).toEqual(shown);
    expect(choices.hasNoMatch).toBe(shown.length === 0);
  });

  test('leaves the picked model, and still says that nothing matches', async () => {
    const { choices } = await editing();
    choices.pickModel(SMALL.id);

    choices.filter('.*(');

    expect(choices.shownModels).toEqual([SMALL]);
    expect(choices.hasNoMatch).toBe(true);
    expect(choices.canSave).toBe(true);
  });

  test('has nothing to match in an empty list', async () => {
    const { choices } = await editing([]);

    choices.filter('large');

    expect(choices.hasNoMatch).toBe(false);
  });
});
