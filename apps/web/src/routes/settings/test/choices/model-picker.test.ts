// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import ModelPicker from '../../components/model-picker.svelte';
import { createChoices } from '../../tools/choices.svelte.ts';
import { createServices } from '../../tools/services.svelte.ts';
import type { FieldChoice, ModelOption } from '../../types/choices.ts';
import type { ServiceCard } from '../../types/services.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import {
  button,
  labels,
  offered,
  pick,
  picked,
  press,
  select,
  textField,
  type,
} from '../fakes/controls.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { fiveChoices, heldChoiceDoors } from '../fakes/model-choices.ts';
import { probe, wordsOf } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

const TIMEOUT = failed({ kind: 'timeout' });

const MAIN = card({ id: FIRST_ID, name: 'Main service' });
const SPARE = card({ id: SECOND_ID, name: 'Spare service' });

const LARGE = { id: 'vendor/large', name: 'Large' };
const SMALL = { id: 'vendor/small', name: null };
const STRONG: FieldChoice = {
  field: 'strong',
  serviceId: FIRST_ID,
  modelId: LARGE.id,
  params: {},
};

let mounted: Record<string, unknown> | null = null;

// The change of a field over stand-in doors, its models not there yet. The strong model has a
// stored choice, the others have none. The services are read through a function, for a list that
// changes while the component is on the page.
async function open(field: FieldChoice['field'], services: () => ServiceCard[]) {
  const held = heldChoiceDoors();
  const choices = createChoices(held.doors);
  choices.load();
  await held.lists.give(0, ok(fiveChoices(STRONG)));
  choices.open(field);
  const props = {
    choices,
    get services() {
      return services();
    },
  };
  mounted = mount(ModelPicker, { target: document.body, props });
  flushSync();
  return held;
}

async function openStrong(models: ModelOption[] = [LARGE, SMALL]) {
  const held = await open('strong', () => [MAIN, SPARE]);
  await held.models.give(0, ok(models));
  return held;
}

// The strong model's change beside the page's own list of services, which a check can change.
async function openOverPage(services: ServiceCard[]) {
  const { doors, lists, checks } = heldDoors();
  const page = createServices(doors);
  page.load();
  await lists.give(0, ok(services));
  await open('strong', () => (page.list.step === 'ready' ? page.list.services : []));
  return { page, lists, checks };
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
}

function region(): Element | null {
  return document.querySelector('[role=status]');
}

function lines(): (string | null)[] {
  return [...document.querySelectorAll('body > p')].map(wordsOf);
}

function alertLines(): (string | null)[] {
  return [...document.querySelectorAll('[role=alert] > p')].map(wordsOf);
}

function buttons(): (string | null)[] {
  return [...document.querySelectorAll('button')].map(wordsOf);
}

// Whether each select and button is disabled, in order.
function areDisabled(): boolean[] {
  const controls = document.querySelectorAll<HTMLSelectElement | HTMLButtonElement>(
    'select, button',
  );
  return [...controls].map(({ disabled }) => disabled);
}

beforeEach(() => {
  setLocale('en');
});

afterEach(takeAway);

describe('the selects', () => {
  test('show the stored choice, a model by its name and id or by its id alone', async () => {
    await openStrong();

    expect(offered('Service')).toEqual(['Choose a service', 'Main service', 'Spare service']);
    expect(picked('Service')).toBe('Main service');
    expect(offered('Model')).toEqual(['Choose a model', 'Large (vendor/large)', 'vendor/small']);
    expect(picked('Model')).toBe('Large (vendor/large)');
    expect(button('Save')?.disabled).toBe(false);
    expect(lines()).toEqual([]);
  });

  test('start with an option that picks nothing, so that the only model can be picked', async () => {
    const { models } = await open('junior', () => [MAIN]);
    expect(picked('Service')).toBe('Choose a service');
    expect(offered('Model')).toEqual(['Choose a model']);

    pick('Service', 'Main service');
    await models.give(0, ok([SMALL]));
    expect(select('Service').options[0]?.value).toBe('');
    expect(select('Model').options[0]?.value).toBe('');
    expect(picked('Model')).toBe('Choose a model');
    expect(button('Save')?.disabled).toBe(true);
    pick('Model', 'vendor/small');

    expect(picked('Model')).toBe('vendor/small');
    expect(button('Save')?.disabled).toBe(false);
  });

  test('let go of a model and of a service by their first option', async () => {
    const { models } = await openStrong();
    pick('Model', 'Choose a model');
    expect(button('Save')?.disabled).toBe(true);

    pick('Service', 'Choose a service');

    expect(picked('Service')).toBe('Choose a service');
    expect(offered('Model')).toEqual(['Choose a model']);
    expect(models.asked).toEqual([FIRST_ID]);
  });

  test('offer a service that comes to the page while the field is changed', async () => {
    const { page, checks, lists } = await openOverPage([MAIN]);
    expect(offered('Service')).toEqual(['Choose a service', 'Main service']);

    page.check(FIRST_ID);
    await checks.give(0, TIMEOUT);
    await lists.give(1, ok([MAIN, SPARE]));

    expect(offered('Service')).toEqual(['Choose a service', 'Main service', 'Spare service']);
    expect(picked('Service')).toBe('Main service');
  });

  test('go back to their first option when the picked service leaves the page', async () => {
    const { page, checks } = await openOverPage([MAIN, SPARE]);
    expect(picked('Service')).toBe('Main service');

    page.check(FIRST_ID);
    await checks.give(0, refused(404, 'service.not_found'));

    expect(offered('Service')).toEqual(['Choose a service', 'Spare service']);
    expect(picked('Service')).toBe('Choose a service');
  });
});

describe('the models of the service', () => {
  test('are told as loading in a region that stays when the words go', async () => {
    const { models } = await open('strong', () => [MAIN]);
    const told = region();
    expect(wordsOf(told)).toBe('Loading the models of the service');
    expect(textField('Find a model')).toBeNull();
    expect(picked('Model')).toBe('Choose a model');

    await models.give(0, ok([LARGE]));

    expect(told?.isConnected).toBe(true);
    expect(told?.childElementCount).toBe(0);
    expect(textField('Find a model')).not.toBeNull();
    expect(picked('Model')).toBe('Large (vendor/large)');
  });

  test('that did not load name the reason, and a press loads them', async () => {
    const { models } = await open('strong', () => [MAIN]);
    await models.give(0, refused(404, 'service.not_found'));
    expect(alertLines()).toEqual([
      'The models of the service did not load',
      'The data service refused the request',
    ]);
    expect(wordsOf(probe('technical-detail'))).toBe('service.not_found');
    expect(probe('technical-detail')?.lang).toBe('en');
    expect(button('Save')?.disabled).toBe(true);

    press('Try again');
    expect(alertLines()).toEqual([]);
    expect(wordsOf(region())).toBe('Loading the models of the service');
    await models.give(1, ok([LARGE]));

    expect(offered('Model')).toEqual(['Choose a model', 'Large (vendor/large)']);
    expect(button('Try again')).toBeNull();
  });

  test('of an empty list are told by a line, with nothing to search', async () => {
    const { models } = await open('junior', () => [MAIN]);
    pick('Service', 'Main service');

    await models.give(0, ok([]));

    expect(lines()).toEqual(['This service has no models listed. Check the service']);
    expect(textField('Find a model')).toBeNull();
    expect(button('Save')?.disabled).toBe(true);
  });

  test('are found by what is typed, and the picked one stays', async () => {
    await openStrong([LARGE, SMALL, { id: 'other', name: 'Smallest' }]);
    pick('Model', 'vendor/small');

    type('Find a model', 'SMALL');
    expect(offered('Model')).toEqual(['Choose a model', 'vendor/small', 'Smallest (other)']);
    expect(lines()).toEqual([]);
    type('Find a model', 'giant');

    expect(offered('Model')).toEqual(['Choose a model', 'vendor/small']);
    expect(picked('Model')).toBe('vendor/small');
    expect(lines()).toEqual(['No model matches']);
    expect(textField('Find a model')?.value).toBe('giant');
  });

  test('without the stored one are told by a line, and it cannot be saved', async () => {
    await openStrong([SMALL]);
    expect(lines()).toEqual(['The chosen model is not in the list of this service']);
    expect(picked('Model')).toBe('Choose a model');
    expect(button('Save')?.disabled).toBe(true);

    pick('Model', 'vendor/small');

    expect(lines()).toEqual([]);
    expect(button('Save')?.disabled).toBe(false);
  });
});

describe('the end of the change', () => {
  test('a stored choice can be cleared', async () => {
    const { sets } = await openStrong();
    expect(buttons()).toEqual(['Save', 'Cancel', 'Clear the choice']);

    press('Clear the choice');

    expect(sets.asked).toEqual([{ field: 'strong', serviceId: null, modelId: null, params: {} }]);
  });

  test('a field without a stored choice has nothing to clear', async () => {
    const { models } = await open('junior', () => [MAIN]);
    pick('Service', 'Main service');
    await models.give(0, ok([LARGE]));
    pick('Model', 'Large (vendor/large)');

    expect(buttons()).toEqual(['Save', 'Cancel']);
  });

  test('a cancelled change goes, and nothing is sent', async () => {
    const { sets } = await openStrong();

    press('Cancel');

    expect(document.querySelectorAll('select, button')).toHaveLength(0);
    expect(sets.asked).toEqual([]);
  });

  test('nothing can be changed while the choice is being saved', async () => {
    const { sets } = await openStrong();
    const told = region();

    press('Save');
    expect(sets.asked).toEqual([STRONG]);
    expect(wordsOf(told)).toBe('Saving the choice');
    expect(areDisabled()).toEqual([true, true, true, true, true]);
    expect(textField('Find a model')?.readOnly).toBe(true);
    await sets.give(0, refused(422, 'request.invalid'));

    expect(told?.isConnected).toBe(true);
    expect(told?.childElementCount).toBe(0);
    expect(areDisabled()).toEqual([false, false, false, false, false]);
    expect(textField('Find a model')?.readOnly).toBe(false);
  });

  test('the models are not asked for again while the choice is being cleared', async () => {
    const { models } = await open('strong', () => [MAIN]);
    await models.give(0, TIMEOUT);

    press('Clear the choice');

    expect(button('Try again')?.disabled).toBe(true);
    expect(wordsOf(region())).toBe('Saving the choice');
  });

  test.each([
    {
      name: 'a refusal',
      trouble: refused(422, 'request.invalid'),
      told: ['The choice was not saved', 'The data service refused the request'],
      detail: 'request.invalid',
      readings: [],
    },
    {
      name: 'an unreadable answer',
      trouble: failed({ kind: 'unreadable', httpStatus: 200 }),
      told: ['The answer did not come. Save again', 'The data service gave an unreadable answer'],
      detail: '200',
      readings: [fiveChoices(STRONG)],
    },
    {
      name: 'no answer',
      trouble: TIMEOUT,
      told: [
        'The answer did not come. Save again',
        'The data service did not answer in 30 seconds',
      ],
      detail: null,
      readings: [fiveChoices(STRONG)],
    },
  ])('$name is told, and what was picked stays', async ({ trouble, told, detail, readings }) => {
    const { lists, sets } = await openStrong();
    pick('Model', 'vendor/small');
    press('Save');

    await sets.give(0, trouble);
    for (const reading of readings) {
      await lists.give(1, ok(reading));
    }

    expect(alertLines()).toEqual(told);
    expect(wordsOf(probe('technical-detail'))).toBe(detail);
    expect(picked('Model')).toBe('vendor/small');
    expect(button('Save')?.disabled).toBe(false);
  });
});

describe.each(['ru', 'zh-Hans', 'ko'] as const)('in %s', (language) => {
  beforeEach(() => {
    setLocale(language);
  });

  function expectOwnTexts(found: (string | null)[], count: number): void {
    expect(new Set(found).size).toBe(count);
    for (const words of found) {
      expect(isInScript(language, words ?? '')).toBe(true);
    }
  }

  test('the labels, the first options and the buttons are of its script', async () => {
    await openStrong();
    const firstOptions = [...document.querySelectorAll('option[value=""]')].map(wordsOf);

    expectOwnTexts([...labels(), ...firstOptions, ...buttons()], 8);
  });

  test('what is told of the models is of its script', async () => {
    const { models } = await open('strong', () => [MAIN]);
    const found = [wordsOf(region())];
    await models.give(0, TIMEOUT);
    found.push(...alertLines(), wordsOf(document.querySelector('[role=alert] + button')));
    await takeAway();
    await openStrong([]);
    found.push(...lines());
    await takeAway();
    await openStrong();
    const [, filterLabel] = labels();
    type(filterLabel ?? '', 'giant');
    found.push(...lines());

    expectOwnTexts(found, 7);
  });

  test('what is told of a save is of its script', async () => {
    const { lists, sets } = await openStrong();
    const [save] = buttons();
    press(save ?? '');
    const found = [wordsOf(region())];
    await sets.give(0, TIMEOUT);
    await lists.give(1, TIMEOUT);
    found.push(...alertLines());
    press(save ?? '');
    await sets.give(1, refused(422, 'request.invalid'));
    found.push(...alertLines());

    expectOwnTexts(found, 5);
  });
});
