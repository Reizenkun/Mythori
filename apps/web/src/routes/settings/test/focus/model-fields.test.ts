// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import type { ApiAnswer } from '../../../../lib/types/api.ts';
import type { Trouble } from '../../../../lib/types/trouble.ts';
import ModelFields from '../../components/model-fields.svelte';
import { createChoices } from '../../tools/choices.svelte.ts';
import { createServices } from '../../tools/services.svelte.ts';
import type { FieldChoice } from '../../types/choices.ts';
import type { ServiceCard } from '../../types/services.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { button, pick, picked, press, textField, type } from '../fakes/controls.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { fiveChoices, heldChoiceDoors } from '../fakes/model-choices.ts';
import { probe, settle, wordsOf } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

// A failure without technical details, and one with them.
const TIMEOUT = failed({ kind: 'timeout' });
const REFUSED = refused(500, 'server.unexpected');
const NOT_FOUND = refused(404, 'service.not_found');

const MAIN = card({ id: FIRST_ID, name: 'Main service' });
const SPARE = card({ id: SECOND_ID, name: 'Spare service' });

const LARGE = { id: 'vendor/large', name: null };
const SMALL = { id: 'vendor/small', name: null };
const STRONG: FieldChoice = {
  field: 'strong',
  serviceId: FIRST_ID,
  modelId: LARGE.id,
  params: {},
};
const CLEARED: FieldChoice = { field: 'strong', serviceId: null, modelId: null, params: {} };

let mounted: Record<string, unknown> | null = null;

// The five rows, the strong model's one with a choice, beside the page's own list of services.
async function showReady(services: ServiceCard[] = [MAIN, SPARE]) {
  const cards = heldDoors();
  const page = createServices(cards.doors);
  page.load();
  await cards.lists.give(0, ok(services));
  const held = heldChoiceDoors();
  const choices = createChoices(held.doors);
  const props = {
    choices,
    get services() {
      return page.list.step === 'ready' ? page.list.services : null;
    },
  };
  mounted = mount(ModelFields, { target: document.body, props });
  choices.load();
  await held.lists.give(0, ok(fiveChoices(STRONG)));
  async function check(answer: ApiAnswer<ServiceCard>): Promise<void> {
    page.check(FIRST_ID);
    await cards.checks.give(0, answer);
  }
  return {
    ...held,
    choices,
    // A good check puts another card of the main service in the place of its card.
    renewMain: () => check(ok({ ...MAIN })),
    // A check that finds the main service gone takes its card away.
    dropMain: () => check(NOT_FOUND),
  };
}

// The same rows with the strong model's change open, its models there.
async function showOpen(services?: ServiceCard[]) {
  const held = await showReady(services);
  press('Change', row('strong'));
  await held.models.give(0, ok([LARGE, SMALL]));
  return held;
}

// The rows after a quiet reading that failed.
async function showStale(reason: Trouble) {
  const held = await showReady();
  held.choices.reread();
  await held.lists.give(1, reason);
  return held;
}

function found<T>(element: T | null | undefined, name: string): T {
  if (!element) {
    throw new Error(`the page shows no ${name}`);
  }
  return element;
}

function row(field: string): HTMLElement {
  return found(
    document.querySelector<HTMLElement>(`[data-probe=model-field][data-value=${field}]`),
    `row of ${field}`,
  );
}

// The button of a row that opens its change.
function opener(field: string): HTMLButtonElement {
  return found(row(field).querySelector<HTMLButtonElement>(':scope > button'), 'button of the row');
}

function isAnyFieldOpen(): boolean {
  return document.querySelector('select') !== null;
}

// Puts the focus on a control as a person does, by the keyboard.
function focusOn(control: HTMLElement | null): HTMLElement {
  const target = found(control, 'control to focus');
  target.focus();
  expect(document.activeElement).toBe(target);
  return target;
}

// A press by the keyboard: the button has the focus.
function pressFocused(words: string, within?: ParentNode): void {
  focusOn(button(words, within));
  press(words, within);
}

// In a window only a heading with a tabindex takes the focus.
function expectOnHeading(heading: Element | null): void {
  expect(document.activeElement).toBe(heading);
  expect(heading?.getAttribute('tabindex')).toBe('-1');
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
});

describe('the change takes the focus while it stays open', () => {
  // The focus is on the block of the field's change, which is named after the field.
  function expectOnChange(field: string): void {
    const change = found(row(field).querySelector('fieldset'), `open change of ${field}`);
    expect(document.activeElement).toBe(change);
    expect(change.getAttribute('tabindex')).toBe('-1');
    expect(change.getAttribute('aria-labelledby')).toBe(row(field).querySelector('h3')?.id);
  }

  // What Enter or the space bar does to a focused button.
  function pressFocusedControl(): void {
    (document.activeElement as HTMLElement).click();
    flushSync();
  }

  test('"Save" keeps the focus while the models load again, and saves when they are there', async () => {
    const { models, renewMain, sets } = await showOpen();
    pick('Model', SMALL.id);
    const save = focusOn(button('Save'));

    await renewMain();
    expect(models.asked).toHaveLength(2);
    expect(save.matches(':disabled')).toBe(false);
    expect(save.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(save);
    pressFocusedControl();
    expect(sets.asked).toEqual([]);
    await models.give(1, ok([LARGE, SMALL]));

    expect(picked('Model')).toBe(SMALL.id);
    expect(save.matches(':disabled')).toBe(false);
    expect(save.getAttribute('aria-disabled')).toBeNull();
    expect(document.activeElement).toBe(save);
    // The press made while the models loaded was not kept for later.
    expect(sets.asked).toEqual([]);
    press('Save');
    expect(sets.asked).toEqual([{ ...STRONG, modelId: SMALL.id }]);
  });

  test.each([
    { end: 'the new list lacks the picked model', answer: ok([LARGE]) },
    { end: 'the models do not load', answer: REFUSED },
  ])('"Save" hands the focus to the open change when $end', async ({ answer }) => {
    const { models, renewMain } = await showOpen();
    pick('Model', SMALL.id);
    const save = focusOn(button('Save'));

    await renewMain();
    expect(models.asked).toHaveLength(2);
    expect(document.activeElement).toBe(save);
    await models.give(1, answer);

    expect(save.matches(':disabled')).toBe(true);
    expect(save.getAttribute('aria-disabled')).toBeNull();
    expectOnChange('strong');
  });

  test('when another card of the service takes "Try again" of its models away', async () => {
    const { models, renewMain } = await showReady();
    press('Change', row('strong'));
    await models.give(0, TIMEOUT);
    focusOn(button('Try again', row('strong')));

    await renewMain();

    expect(button('Try again')).toBeNull();
    expect(models.asked).toHaveLength(2);
    expectOnChange('strong');
  });

  test.each([
    { left: 'another service stays', services: [MAIN, SPARE] },
    { left: 'no service stays', services: [MAIN] },
  ])('when the service leaves under the field that finds a model, and $left', async (given) => {
    const { dropMain } = await showOpen(given.services);
    focusOn(textField('Find a model'));

    await dropMain();

    expect(textField('Find a model')).toBeNull();
    expectOnChange('strong');
  });

  test.each([
    { end: 'fail', answer: TIMEOUT, told: 'The models of the service did not load' },
    { end: 'come empty', answer: ok([]), told: null },
  ])('when the models $end under the field that finds one', async ({ answer, told }) => {
    const { models } = await showReady();
    press('Change', row('strong'));
    focusOn(textField('Find a model'));
    type('Find a model', 'sm');

    await models.give(0, answer);
    expect(textField('Find a model')).toBeNull();
    expectOnChange('strong');
    pressFocusedControl();

    expect(isAnyFieldOpen()).toBe(true);
    expect(wordsOf(document.querySelector('[role=alert] > p'))).toBe(told);
  });
});

describe('the button of the row takes the focus', () => {
  test.each([
    { end: 'a good save', words: 'Save', answer: ok(STRONG) },
    { end: 'a good clearing', words: 'Clear the choice', answer: ok(CLEARED) },
    { end: 'a cancel', words: 'Cancel', answer: null },
  ])('after $end', async ({ words, answer }) => {
    const { sets } = await showOpen();

    pressFocused(words);
    await settle();
    if (answer !== null) {
      await sets.give(0, answer);
    }

    expect(isAnyFieldOpen()).toBe(false);
    expect(document.activeElement).toBe(opener('strong'));
  });

  test('when the rows that are read again hold the save in doubt', async () => {
    const { choices, lists, sets } = await showOpen();
    pick('Model', SMALL.id);
    press('Save');
    await sets.give(0, TIMEOUT);
    await lists.give(1, TIMEOUT);
    focusOn(button('Cancel'));

    choices.reread();
    await lists.give(2, ok(fiveChoices({ ...STRONG, modelId: SMALL.id })));

    expect(document.querySelector('[role=alert]')).toBeNull();
    expect(isAnyFieldOpen()).toBe(false);
    expect(document.activeElement).toBe(opener('strong'));
  });
});

describe('the heading of the row takes the focus, its button being switched off', () => {
  test('when the last service leaves under the button itself', async () => {
    const { dropMain } = await showReady([MAIN]);
    focusOn(opener('strong'));

    await dropMain();

    expect(opener('strong').disabled).toBe(true);
    expectOnHeading(row('strong').querySelector('h3'));
  });

  test('after a cancel without a service left', async () => {
    const { dropMain } = await showReady([MAIN]);
    press('Choose a model', row('junior'));
    await dropMain();
    expect(opener('junior').disabled).toBe(true);

    pressFocused('Cancel');
    await settle();

    expect(isAnyFieldOpen()).toBe(false);
    expectOnHeading(row('junior').querySelector('h3'));
  });
});

describe('the heading of the section takes the focus', () => {
  // What opens the technical details of the old rows.
  function summary(): HTMLElement | null {
    return probe('choices-stale')?.querySelector('summary') ?? null;
  }

  test.each([
    { what: '"Try again"', of: () => probe('choices-reread') },
    { what: 'the technical details', of: summary },
  ])('when a good reading takes $what of the old rows away', async ({ of }) => {
    const { choices, lists } = await showStale(REFUSED);
    focusOn(of());

    choices.reread();
    await lists.give(2, ok(fiveChoices(STRONG)));

    expect(probe('choices-stale')).toBeNull();
    expectOnHeading(document.querySelector('h2'));
  });

  test('when the next failure of the old rows has no technical details', async () => {
    const { choices, lists } = await showStale(REFUSED);
    focusOn(summary());

    choices.reread();
    await lists.give(2, TIMEOUT);

    expect(summary()).toBeNull();
    expect(wordsOf(probe('choices-reread'))).toBe('Try again');
    expectOnHeading(document.querySelector('h2'));
  });
});

test('a good save leaves the focus on the button of another row', async () => {
  const { sets } = await showOpen();
  pressFocused('Save');
  const moved = focusOn(opener('junior'));

  await sets.give(0, ok(STRONG));

  expect(isAnyFieldOpen()).toBe(false);
  expect(document.activeElement).toBe(moved);
});
