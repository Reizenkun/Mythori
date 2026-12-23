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
const UNREACHABLE = failed({ kind: 'unreachable' });
const REFUSED = refused(422, 'request.invalid');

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
const CLEARED: FieldChoice = { field: 'strong', serviceId: null, modelId: null, params: {} };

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
async function openOverPage(services: ServiceCard[] = [MAIN, SPARE]) {
  const { doors, lists: cards, checks } = heldDoors();
  const page = createServices(doors);
  page.load();
  await cards.give(0, ok(services));
  const held = await open('strong', () => (page.list.step === 'ready' ? page.list.services : []));
  // The first check of the test ends well: another card of the same service comes to the page.
  async function renew(service: ServiceCard): Promise<void> {
    page.check(service.id);
    await checks.give(0, ok({ ...service }));
  }
  return { ...held, page, cards, checks, renew };
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
}

function alertLines(): (string | null)[] {
  return [...document.querySelectorAll('[role=alert] > p')].map(wordsOf);
}

function buttons(): (string | null)[] {
  return [...document.querySelectorAll('button')].map(wordsOf);
}

const USABLE = { isDisabled: false, ariaDisabled: null };
const UNDER_WAY = { isDisabled: false, ariaDisabled: 'true' };

function buttonStates() {
  return [...document.querySelectorAll('button')].map((shown) => ({
    isDisabled: shown.disabled,
    ariaDisabled: shown.getAttribute('aria-disabled'),
  }));
}

function areSelectsDisabled(): boolean[] {
  return [...document.querySelectorAll('select')].map(({ disabled }) => disabled);
}

// A press by the keyboard: the button has the focus.
function pressFocused(words: string): HTMLButtonElement | null {
  const pressed = button(words);
  pressed?.focus();
  press(words);
  return pressed;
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
    const { page, checks, cards } = await openOverPage([MAIN]);
    expect(offered('Service')).toEqual(['Choose a service', 'Main service']);

    page.check(FIRST_ID);
    await checks.give(0, TIMEOUT);
    await cards.give(1, ok([MAIN, SPARE]));

    expect(offered('Service')).toEqual(['Choose a service', 'Main service', 'Spare service']);
    expect(picked('Service')).toBe('Main service');
  });

  test('go back to their first options when the picked service leaves the page', async () => {
    const { page, checks, models, sets } = await openOverPage();
    await models.give(0, ok([LARGE, SMALL]));
    pick('Model', 'vendor/small');
    expect(button('Save')?.disabled).toBe(false);

    page.check(FIRST_ID);
    await checks.give(0, refused(404, 'service.not_found'));

    expect(offered('Service')).toEqual(['Choose a service', 'Spare service']);
    expect(picked('Service')).toBe('Choose a service');
    expect(offered('Model')).toEqual(['Choose a model']);
    expect(button('Save')?.disabled).toBe(true);
    button('Save')?.click();
    expect(sets.asked).toEqual([]);
  });

  test('go back too when the service leaves during a save, and its refusal stays told', async () => {
    const { page, checks, models, sets } = await openOverPage();
    await models.give(0, ok([LARGE]));
    press('Save');
    page.check(FIRST_ID);
    await checks.give(0, refused(404, 'service.not_found'));

    await sets.give(0, REFUSED);

    expect(alertLines()).toEqual([
      'The choice was not saved',
      'The data service refused the request',
    ]);
    expect(picked('Service')).toBe('Choose a service');
    expect(offered('Model')).toEqual(['Choose a model']);
  });

  test('of a stored service the page does not have leave the choice to be cleared', async () => {
    const { models, sets } = await open('strong', () => [SPARE]);
    await models.give(0, ok([LARGE]));
    expect(picked('Service')).toBe('Choose a service');
    expect(offered('Model')).toEqual(['Choose a model']);
    expect(button('Save')?.disabled).toBe(true);

    press('Clear the choice');

    expect(sets.asked).toEqual([CLEARED]);
  });
});

describe('the models of the service', () => {
  test('can be searched before they come, and have nothing to pick until then', async () => {
    const { models } = await open('strong', () => [MAIN]);
    expect(textField('Find a model')).not.toBeNull();
    expect(picked('Model')).toBe('Choose a model');

    await models.give(0, ok([LARGE]));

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
    expect(textField('Find a model')).toBeNull();
    expect(button('Save')?.disabled).toBe(true);

    pressFocused('Try again');
    expect(alertLines()).toEqual([]);
    expect(document.activeElement).toBe(select('Service'));
    expect(models.asked).toEqual([FIRST_ID, FIRST_ID]);
    await models.give(1, ok([LARGE]));

    expect(offered('Model')).toEqual(['Choose a model', 'Large (vendor/large)']);
    expect(button('Try again')).toBeNull();
  });

  test('of an empty list have nothing to search', async () => {
    await openStrong([]);

    expect(textField('Find a model')).toBeNull();
    expect(button('Save')?.disabled).toBe(true);
  });

  test('are found by what is typed, and the picked one stays', async () => {
    await openStrong([LARGE, SMALL, { id: 'other', name: 'Smallest' }]);
    pick('Model', 'vendor/small');

    type('Find a model', 'SMALL');
    expect(offered('Model')).toEqual(['Choose a model', 'vendor/small', 'Smallest (other)']);
    type('Find a model', 'giant');

    expect(offered('Model')).toEqual(['Choose a model', 'vendor/small']);
    expect(picked('Model')).toBe('vendor/small');
    expect(textField('Find a model')?.value).toBe('giant');
  });

  test('without the stored one do not let it be saved', async () => {
    await openStrong([SMALL]);
    expect(picked('Model')).toBe('Choose a model');
    expect(button('Save')?.disabled).toBe(true);

    pick('Model', 'vendor/small');

    expect(button('Save')?.disabled).toBe(false);
  });
});

describe('another card of a service', () => {
  test('asks for the models of the picked one again', async () => {
    const { models, renew } = await openOverPage();
    await models.give(0, ok([]));
    expect(models.asked).toEqual([FIRST_ID]);

    await renew(MAIN);
    expect(models.asked).toEqual([FIRST_ID, FIRST_ID]);
    await models.give(1, ok([SMALL]));

    expect(offered('Model')).toEqual(['Choose a model', 'vendor/small']);
  });

  test('lets the stored model be saved when the new list holds it', async () => {
    const { models, renew } = await openOverPage();
    await models.give(0, ok([SMALL]));
    expect(button('Save')?.disabled).toBe(true);

    await renew(MAIN);
    await models.give(1, ok([LARGE, SMALL]));

    expect(picked('Model')).toBe('Large (vendor/large)');
    expect(button('Save')?.disabled).toBe(false);
  });

  test('leaves the field that finds a model as it was, with its focus and its text', async () => {
    const { models, renew } = await openOverPage();
    await models.give(0, ok([LARGE, SMALL]));
    const field = textField('Find a model');
    field?.focus();
    type('Find a model', 'lar');

    await renew(MAIN);
    expect(models.asked).toEqual([FIRST_ID, FIRST_ID]);
    expect(offered('Model')).toEqual(['Choose a model']);
    expect(textField('Find a model')).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field?.value).toBe('lar');
    await models.give(1, ok([LARGE, SMALL]));

    expect(textField('Find a model')).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field?.value).toBe('lar');
    expect(offered('Model')).toEqual(['Choose a model', 'Large (vendor/large)']);
  });

  test('asks for nothing when another service is picked', async () => {
    const { models, renew } = await openOverPage();
    await models.give(0, ok([LARGE]));

    await renew(SPARE);

    expect(models.asked).toEqual([FIRST_ID]);
    expect(picked('Model')).toBe('Large (vendor/large)');
  });

  test('that came during a save is noticed when the save is refused', async () => {
    const { models, sets, renew } = await openOverPage();
    await models.give(0, ok([LARGE]));
    press('Save');

    await renew(MAIN);
    expect(models.asked).toEqual([FIRST_ID]);
    await sets.give(0, REFUSED);

    expect(models.asked).toEqual([FIRST_ID, FIRST_ID]);
    expect(alertLines()[0]).toBe('The choice was not saved');
  });

  test('that came while no service was picked asks once for the next pick', async () => {
    const { models, renew } = await openOverPage();
    await models.give(0, ok([LARGE]));
    pick('Service', 'Choose a service');
    await renew(MAIN);
    expect(models.asked).toEqual([FIRST_ID]);

    pick('Service', 'Main service');

    expect(models.asked).toEqual([FIRST_ID, FIRST_ID]);
  });
});

describe('the end of the change', () => {
  test('a stored choice can be cleared', async () => {
    const { sets } = await openStrong();
    expect(buttons()).toEqual(['Save', 'Cancel', 'Clear the choice']);

    press('Clear the choice');

    expect(sets.asked).toEqual([CLEARED]);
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

  test('nothing can be saved while nothing is picked', async () => {
    await open('junior', () => [MAIN]);

    expect(buttonStates()).toEqual([{ isDisabled: true, ariaDisabled: null }, USABLE]);
  });

  test('while the models load, "Save" is busy with a model picked and switched off with none', async () => {
    const { sets } = await open('strong', () => [MAIN, SPARE]);
    expect(buttonStates()).toEqual([UNDER_WAY, USABLE, USABLE]);
    press('Save');
    expect(sets.asked).toEqual([]);

    pick('Service', 'Spare service');

    expect(buttonStates()).toEqual([{ isDisabled: true, ariaDisabled: null }, USABLE, USABLE]);
  });

  test('nothing can be changed while the choice is being saved', async () => {
    const { sets } = await openStrong();
    expect(buttonStates()).toEqual([USABLE, USABLE, USABLE]);

    const save = pressFocused('Save');
    expect(areSelectsDisabled()).toEqual([true, true]);
    expect(textField('Find a model')?.readOnly).toBe(true);
    expect(buttonStates()).toEqual([UNDER_WAY, UNDER_WAY, UNDER_WAY]);
    press('Save');
    press('Clear the choice');
    expect(sets.asked).toEqual([STRONG]);
    expect(document.activeElement).toBe(save);
    await sets.give(0, REFUSED);

    expect(areSelectsDisabled()).toEqual([false, false]);
    expect(textField('Find a model')?.readOnly).toBe(false);
    expect(buttonStates()).toEqual([USABLE, USABLE, USABLE]);
  });

  test('a cancel pressed during a save leaves the editor and the focus where they are', async () => {
    await openStrong();
    press('Save');

    const cancel = pressFocused('Cancel');

    expect(cancel?.isConnected).toBe(true);
    expect(document.activeElement).toBe(cancel);
  });

  test('the models are not asked for again while the choice is being cleared', async () => {
    const { models } = await open('strong', () => [MAIN]);
    await models.give(0, TIMEOUT);
    press('Clear the choice');

    const again = pressFocused('Try again');

    expect(again?.disabled).toBe(false);
    expect(again?.getAttribute('aria-disabled')).toBe('true');
    expect(models.asked).toEqual([FIRST_ID]);
    expect(document.activeElement).toBe(again);
  });

  test.each([
    {
      name: 'a refused save',
      action: 'Save',
      trouble: REFUSED,
      reading: null,
      told: ['The choice was not saved', 'The data service refused the request'],
      detail: 'request.invalid',
      absent: 'may not',
    },
    {
      name: 'a save the rows do not show',
      action: 'Save',
      trouble: failed({ kind: 'unreadable', httpStatus: 200 }),
      reading: ok(fiveChoices(STRONG)),
      told: [
        'The choice may not have been saved. Save again',
        'The data service gave an unreadable answer',
      ],
      detail: '200',
      absent: 'was not',
    },
    {
      name: 'a save in doubt',
      action: 'Save',
      trouble: TIMEOUT,
      reading: UNREACHABLE,
      told: [
        'The choice may not have been saved. Save again',
        'The data service did not answer in 30 seconds',
      ],
      detail: null,
      absent: 'cleared',
    },
    {
      name: 'a refused clearing',
      action: 'Clear the choice',
      trouble: REFUSED,
      reading: null,
      told: ['The choice was not cleared', 'The data service refused the request'],
      detail: 'request.invalid',
      absent: 'saved',
    },
    {
      name: 'a clearing in doubt',
      action: 'Clear the choice',
      trouble: TIMEOUT,
      reading: UNREACHABLE,
      told: [
        'The choice may not have been cleared. Clear it again',
        'The data service did not answer in 30 seconds',
      ],
      detail: null,
      absent: 'Save again',
    },
  ])('$name is told, and what was picked stays', async (row) => {
    const { lists, sets } = await openStrong();
    pick('Model', 'vendor/small');
    press(row.action);

    await sets.give(0, row.trouble);
    if (row.reading !== null) {
      await lists.give(1, row.reading);
    }

    expect(alertLines()).toEqual(row.told);
    expect(wordsOf(probe('technical-detail'))).toBe(row.detail);
    expect(document.body.textContent).not.toContain(row.absent);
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

  test('what is told of models that did not load is of its script', async () => {
    const { models } = await open('strong', () => [MAIN]);
    await models.give(0, TIMEOUT);

    const again = wordsOf(document.querySelector('[role=alert] + button'));
    expectOwnTexts([...alertLines(), again], 3);
  });

  test('what is told of a save and of a clearing is of its script', async () => {
    const SAVE = 0;
    const CLEAR = 2;
    const found: (string | null)[] = [];
    // Each on a change opened anew: after a save in doubt the choices are read again, and that
    // reading would still be out at the next press.
    for (const place of [SAVE, CLEAR]) {
      const { lists, sets } = await openStrong();
      const action = buttons()[place] ?? '';
      press(action);
      await sets.give(0, REFUSED);
      found.push(alertLines()[0] ?? null);
      press(action);
      await sets.give(1, TIMEOUT);
      await lists.give(1, UNREACHABLE);
      found.push(alertLines()[0] ?? null);
      await takeAway();
    }

    expectOwnTexts(found, 4);
  });
});
