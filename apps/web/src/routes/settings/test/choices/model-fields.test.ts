// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { type Locale, setLocale } from 'yapyak';
import { stubFetch } from '../../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import ModelFields from '../../components/model-fields.svelte';
import { windowChoiceDoors } from '../../tools/choice-doors.ts';
import { createChoices } from '../../tools/choices.svelte.ts';
import { createServices } from '../../tools/services.svelte.ts';
import type { Choices, FieldChoice, ModelOption } from '../../types/choices.ts';
import type { ServiceCard } from '../../types/services.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { button, labels, pick, press, type } from '../fakes/controls.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { backendModel, fiveChoices, heldChoiceDoors } from '../fakes/model-choices.ts';
import { probe, settle, wordsOf } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

const TIMEOUT = failed({ kind: 'timeout' });
const UNREACHABLE = failed({ kind: 'unreachable' });
const REFUSED = refused(422, 'request.invalid');

const ALL_DISABLED = [true, true, true, true, true];
const ALL_ENABLED = [false, false, false, false, false];

const SERVICES = [
  card({ id: FIRST_ID, name: 'Main service' }),
  card({ id: SECOND_ID, name: 'Spare service' }),
];
const STRONG: FieldChoice = {
  field: 'strong',
  serviceId: FIRST_ID,
  modelId: 'vendor/large',
  params: { temperature: 0.4 },
};
const CLEARED: FieldChoice = { field: 'strong', serviceId: null, modelId: null, params: {} };
const LARGE = { id: 'vendor/large', name: null };
const SMALL = { id: 'vendor/small', name: null };

let mounted: Record<string, unknown> | null = null;

// The services are read through a function, for a list that changes while the section is shown.
function show(choices: Choices, services: () => ServiceCard[] | null): void {
  const props = {
    choices,
    get services() {
      return services();
    },
  };
  mounted = mount(ModelFields, { target: document.body, props });
  flushSync();
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
}

// The choices over stand-in doors, asked for once.
function showLoading(services: () => ServiceCard[] | null = () => SERVICES) {
  const held = heldChoiceDoors();
  const choices = createChoices(held.doors);
  show(choices, services);
  choices.load();
  flushSync();
  return { ...held, choices };
}

// The five rows, the strong model's one with a choice.
async function showReady(services?: () => ServiceCard[] | null) {
  const held = showLoading(services);
  await held.lists.give(0, ok(fiveChoices(STRONG)));
  return held;
}

// The strong model's change with these models of its service.
async function showOpen(models: ModelOption[] = [LARGE, SMALL]) {
  const held = await showReady();
  opener('strong').click();
  await held.models.give(0, ok(models));
  return held;
}

// Another model sent for the strong field, without an answer to it or to the reading after it.
async function showInDoubt() {
  const held = await showOpen();
  pick('Model', 'vendor/small');
  press('Save');
  await held.sets.give(0, TIMEOUT);
  await held.lists.give(1, UNREACHABLE);
  return held;
}

// The rows after a quiet reading that failed.
async function showStale() {
  const held = await showReady();
  held.choices.reread();
  await held.lists.give(1, UNREACHABLE);
  return held;
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-probe=model-field]')];
}

function row(field: string): HTMLElement {
  const found = rows().find((candidate) => candidate.dataset.value === field);
  if (found === undefined) {
    throw new Error(`no row of the field ${field}`);
  }
  return found;
}

// What a row says of its field, the words of its button last.
function rowWords(field: string): (string | null)[] {
  return [...row(field).querySelectorAll(':scope > :is(h3, p, button)')].map(wordsOf);
}

// The button of a row that opens its change.
function opener(field: string): HTMLButtonElement {
  const found = row(field).querySelector<HTMLButtonElement>(':scope > button');
  if (found === null) {
    throw new Error(`no button in the row of the field ${field}`);
  }
  return found;
}

function openers(): HTMLButtonElement[] {
  return rows().map((shown) => opener(shown.dataset.value ?? ''));
}

function areDisabled(): boolean[] {
  return openers().map(({ disabled }) => disabled);
}

function attributes(elements: Element[], name: string): (string | null)[] {
  return elements.map((element) => element.getAttribute(name));
}

function rowsBeingChanged(): HTMLElement[] {
  return rows().filter((shown) => shown.querySelector('select') !== null);
}

// The words beside the rows, and not in one.
function lines(): (string | null)[] {
  return [...document.querySelectorAll('body > p')].map(wordsOf);
}

function alertLines(): (string | null)[] {
  return [...document.querySelectorAll('[role=alert] > p')].map(wordsOf);
}

function region(): HTMLElement | null {
  return probe('choices-status');
}

// The lines of the strong model's own region.
function told(): (string | null)[] {
  return [...(probe('field-status', row('strong'))?.children ?? [])].map(wordsOf);
}

function heading(): HTMLHeadingElement | null {
  return document.querySelector('h2');
}

// A press by the keyboard: the button has the focus.
function pressFocused(words: string, within?: ParentNode): HTMLButtonElement | null {
  const pressed = button(words, within);
  pressed?.focus();
  press(words, within);
  return pressed;
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  await takeAway();
  removeFakeShell();
});

test('five rows by name, a chosen one with its model and its service', async () => {
  await showReady();

  expect(rows().map((shown) => wordsOf(shown.querySelector('h3')))).toEqual([
    'Junior model',
    'Middle model',
    'Strong model',
    'Uncensored model',
    'Extraction agent model',
  ]);
  expect(rowWords('junior')).toEqual(['Junior model', 'Not chosen', 'Choose a model']);
  expect(rowWords('strong')).toEqual(['Strong model', 'vendor/large', 'Main service', 'Change']);
  expect(areDisabled()).toEqual(ALL_ENABLED);
  expect(lines()).toEqual([]);
});

test('the section and each row have a heading that can take the focus', async () => {
  await showReady();

  expect(wordsOf(heading())).toBe('Models for the work');
  expect(heading()?.getAttribute('tabindex')).toBe('-1');
  const names = rows().map((shown) => shown.querySelector(':scope > h3'));
  expect(names.map((name) => name?.getAttribute('tabindex'))).toEqual(Array(5).fill('-1'));
});

test('the choices are told as loading in a region that stays when the words go', async () => {
  const { lists } = showLoading();
  const shown = region();
  expect(wordsOf(shown)).toBe('Loading the chosen models');
  expect(shown?.getAttribute('role')).toBe('status');
  expect(shown?.hasAttribute('tabindex')).toBe(false);
  expect(rows()).toEqual([]);

  await lists.give(0, ok(fiveChoices()));

  expect(shown?.isConnected).toBe(true);
  expect(shown?.childElementCount).toBe(0);
  expect(rows()).toHaveLength(5);
});

test('choices that did not load name the reason, and a press loads them', async () => {
  const { lists } = showLoading();
  await lists.give(0, refused(500, 'server.unexpected'));
  expect(alertLines()).toEqual([
    'The chosen models did not load',
    'The data service ran into an error',
  ]);
  expect(wordsOf(probe('technical-detail'))).toBe('server.unexpected');
  expect(probe('technical-detail')?.lang).toBe('en');
  expect(rows()).toEqual([]);

  pressFocused('Try again');
  expect(alertLines()).toEqual([]);
  expect(wordsOf(region())).toBe('Loading the chosen models');
  expect(document.activeElement).toBe(heading());
  expect(lists.asked).toHaveLength(2);
  await lists.give(1, ok(fiveChoices()));

  expect(rows()).toHaveLength(5);
});

test('without the list of services a row has the model alone, and nothing is changed', async () => {
  await showReady(() => null);

  expect(rowWords('strong')).toEqual(['Strong model', 'vendor/large', 'Change']);
  expect(areDisabled()).toEqual(ALL_DISABLED);
  expect(lines()).toEqual([]);
});

test('without a service a line says so, and nothing is changed', async () => {
  await showReady(() => []);

  expect(lines()).toEqual(['No model services yet. Add one above']);
  expect(rowWords('strong')).toEqual(['Strong model', 'vendor/large', 'Change']);
  expect(areDisabled()).toEqual(ALL_DISABLED);
});

test('a field is changed under its own row, one at a time', async () => {
  await showReady();

  press('Change', row('strong'));
  expect(rowsBeingChanged()).toEqual([row('strong')]);
  press('Choose a model', row('junior'));

  expect(rowsBeingChanged()).toEqual([row('junior')]);
});

test('no field can be opened while a save is out', async () => {
  const { models, sets } = await showOpen();
  expect(attributes(openers(), 'aria-disabled')).toEqual([null, null, null, null, null]);

  press('Save');
  expect(areDisabled()).toEqual(ALL_ENABLED);
  expect(attributes(openers(), 'aria-disabled')).toEqual(['true', 'true', 'true', 'true', 'true']);
  opener('junior').click();
  flushSync();
  expect(rowsBeingChanged()).toEqual([row('strong')]);
  await sets.give(0, REFUSED);

  expect(attributes(openers(), 'aria-disabled')).toEqual([null, null, null, null, null]);
  expect(models.asked).toHaveLength(1);
});

test('the button of a row is named with its field, and says whether the change is open', async () => {
  await showReady();

  const names = openers().map((shown) => {
    const ids = shown.getAttribute('aria-labelledby')?.split(' ') ?? [];
    const parts = ids.map((id) => document.getElementById(id));
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(shown.parentElement?.querySelector('h3'));
    expect(parts[1]).toBe(shown);
    return parts.map(wordsOf).join(' ');
  });
  expect(new Set(names).size).toBe(5);
  expect(names[2]).toBe('Strong model Change');

  expect(attributes(openers(), 'aria-expanded')).toEqual(Array(5).fill('false'));
  press('Change', row('strong'));
  const open = openers().filter((shown) => shown.getAttribute('aria-expanded') === 'true');
  expect(open).toEqual([opener('strong')]);
});

test('a model of another service is picked, saved and shown', async () => {
  fakeShell(() => ({ port: 4100, token: '0123456789abcdef'.repeat(4) }));
  const saved = { field: 'strong', serviceId: SECOND_ID, modelId: 'other/new', params: {} };
  const calls = stubFetch(({ method, url }) => {
    if (method === 'PUT') {
      return Response.json(saved);
    }
    const isList = url.endsWith('/api/model-choices');
    const models = [backendModel({ id: 'other/new', name: 'New' })];
    return Response.json(isList ? fiveChoices(STRONG) : models);
  });
  const choices = createChoices(windowChoiceDoors());
  show(choices, () => SERVICES);
  choices.load();
  await settle();

  press('Change', row('strong'));
  await settle();
  pick('Service', 'Spare service');
  await settle();
  pick('Model', 'New (other/new)');
  press('Save');
  await settle();

  const backend = 'http://127.0.0.1:4100/api';
  expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
    `GET ${backend}/model-choices`,
    `GET ${backend}/model-services/${FIRST_ID}/models`,
    `GET ${backend}/model-services/${SECOND_ID}/models`,
    `PUT ${backend}/model-choices/strong`,
  ]);
  expect(JSON.parse(calls[3]?.body ?? '')).toStrictEqual({
    serviceId: SECOND_ID,
    modelId: 'other/new',
    params: {},
  });
  expect(rowWords('strong')).toEqual(['Strong model', 'other/new', 'Spare service', 'Change']);
  expect(rowsBeingChanged()).toEqual([]);
});

test('a cleared choice leaves its row without a model', async () => {
  const { sets } = await showReady();
  press('Change', row('strong'));

  press('Clear the choice');
  await sets.give(0, ok({ field: 'strong', serviceId: null, modelId: null, params: {} }));

  expect(rowWords('strong')).toEqual(['Strong model', 'Not chosen', 'Choose a model']);
  expect(rowsBeingChanged()).toEqual([]);
});

test('the region of a row is there before its change opens, and tells of the models', async () => {
  const { models } = await showReady();
  const shown = probe('field-status', row('strong'));
  expect(shown?.getAttribute('role')).toBe('status');
  expect(shown?.hasAttribute('tabindex')).toBe(false);
  expect(told()).toEqual([]);

  press('Change', row('strong'));
  expect(told()).toEqual(['Loading the models of the service']);
  await models.give(0, ok([]));

  expect(told()).toEqual([
    'This service has no models listed. Check the service',
    'The chosen model is not in the list of this service',
  ]);
  expect(probe('field-status', row('strong'))).toBe(shown);
  expect(wordsOf(probe('field-status', row('junior')))).toBe('');
});

test('the region of a row tells of a filter and of a stored model without a match', async () => {
  await showOpen([SMALL]);
  expect(told()).toEqual(['The chosen model is not in the list of this service']);

  type('Find a model', 'giant');
  expect(told()).toEqual([
    'No model matches',
    'The chosen model is not in the list of this service',
  ]);
  type('Find a model', '');
  pick('Model', 'vendor/small');

  expect(told()).toEqual([]);
});

test('the region of a row tells of the action that is out alone', async () => {
  const { sets } = await showOpen();
  type('Find a model', 'giant');
  expect(told()).toEqual(['No model matches']);

  press('Save');
  expect(told()).toEqual(['Saving the choice']);
  await sets.give(0, REFUSED);
  expect(told()).toEqual(['No model matches']);
  press('Clear the choice');

  expect(told()).toEqual(['Clearing the choice']);
  expect(document.body.textContent).not.toContain('Saving the choice');
  await sets.give(1, TIMEOUT);
  expect(told()).toEqual(['Clearing the choice']);
  expect(wordsOf(region())).toBe('');
});

test.each([
  { name: 'a good save', words: 'Save', answer: ok(STRONG) },
  { name: 'a good clearing', words: 'Clear the choice', answer: ok(CLEARED) },
  { name: 'a cancel', words: 'Cancel', answer: null },
])('$name gives the focus to the button of the row', async ({ words, answer }) => {
  const { sets } = await showOpen();

  pressFocused(words);
  if (answer !== null) {
    await sets.give(0, answer);
  }

  expect(rowsBeingChanged()).toEqual([]);
  expect(document.activeElement).toBe(opener('strong'));
});

test('without a service left, a cancel gives the focus to the heading of the row', async () => {
  const { doors, lists, checks } = heldDoors();
  const page = createServices(doors);
  page.load();
  await lists.give(0, ok(SERVICES.slice(0, 1)));
  await showReady(() => (page.list.step === 'ready' ? page.list.services : null));
  press('Choose a model', row('junior'));
  page.check(FIRST_ID);
  await checks.give(0, refused(404, 'service.not_found'));
  expect(opener('junior').disabled).toBe(true);

  pressFocused('Cancel');

  expect(rowsBeingChanged()).toEqual([]);
  expect(document.activeElement).toBe(row('junior').querySelector('h3'));
});

test('rows that may be old stay under an alert with the reason', async () => {
  await showStale();

  expect(alertLines()).toEqual([
    'The list of chosen models may be out of date',
    'No connection to the data service',
  ]);
  const alert = probe('choices-stale');
  expect(alert?.getAttribute('role')).toBe('alert');
  expect(rowWords('strong')).toEqual(['Strong model', 'vendor/large', 'Main service', 'Change']);
  const following = Node.DOCUMENT_POSITION_FOLLOWING;
  expect(alert?.compareDocumentPosition(row('junior'))).toBe(following);
  expect(wordsOf(region())).toBe('');
});

test('rows that may be old are read again by a press, which keeps the focus', async () => {
  const { lists } = await showStale();
  expect(probe('choices-reread')?.hasAttribute('aria-disabled')).toBe(false);

  const again = pressFocused('Try again');
  expect(wordsOf(region())).toBe('Loading the chosen models again');
  expect(again?.getAttribute('aria-disabled')).toBe('true');
  expect(again?.disabled).toBe(false);
  press('Try again');
  expect(lists.asked).toHaveLength(3);
  expect(document.activeElement).toBe(again);
  await lists.give(2, refused(500, 'server.unexpected'));

  expect(alertLines()).toEqual([
    'The list of chosen models may be out of date',
    'The data service ran into an error',
  ]);
  expect(wordsOf(probe('technical-detail'))).toBe('server.unexpected');
  expect(wordsOf(region())).toBe('');
  expect(again?.hasAttribute('aria-disabled')).toBe(false);
  expect(again?.isConnected).toBe(true);
  expect(document.activeElement).toBe(again);
});

test('a reading that fails takes no focus', async () => {
  const { lists } = await showStale();

  press('Try again');
  await lists.give(2, UNREACHABLE);

  expect(document.activeElement).toBe(document.body);
});

test('good rows take the alert away, and the heading takes the focus of its button', async () => {
  const { lists } = await showStale();

  pressFocused('Try again');
  await lists.give(2, ok(fiveChoices()));

  expect(probe('choices-stale')).toBeNull();
  expect(probe('choices-reread')).toBeNull();
  expect(rowWords('strong')).toEqual(['Strong model', 'Not chosen', 'Choose a model']);
  expect(document.activeElement).toBe(heading());
});

test('good rows leave the focus where the user moved it meanwhile', async () => {
  const { lists } = await showStale();

  pressFocused('Try again');
  opener('middle').focus();
  await lists.give(2, ok(fiveChoices()));

  expect(probe('choices-stale')).toBeNull();
  expect(document.activeElement).toBe(opener('middle'));
});

test('a save in doubt is told as not saved by good rows without it', async () => {
  const { lists } = await showInDoubt();

  probe('choices-reread')?.click();
  await lists.give(2, ok(fiveChoices(STRONG)));

  expect(alertLines()).toEqual([
    'The choice was not saved',
    'The data service did not answer in 30 seconds',
  ]);
  expect(document.body.textContent).not.toContain('Save again');
});

test('a save in doubt ends well by the rows that hold it, and the heading takes the focus', async () => {
  const { lists } = await showInDoubt();

  probe('choices-reread')?.click();
  button('Cancel')?.focus();
  await lists.give(2, ok(fiveChoices({ ...STRONG, modelId: SMALL.id })));

  expect(alertLines()).toEqual([]);
  expect(rowsBeingChanged()).toEqual([]);
  expect(document.activeElement).toBe(heading());
});

function expectOwnTexts(language: Locale, found: (string | null)[], count: number): void {
  expect(new Set(found).size).toBe(count);
  for (const words of found) {
    expect(isInScript(language, words ?? '')).toBe(true);
  }
}

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every label is of its script',
  async (language) => {
    setLocale(language);

    const { lists } = showLoading(() => []);
    const found = [wordsOf(heading()), wordsOf(region()), ...lines()];
    await lists.give(0, UNREACHABLE);
    found.push(...alertLines(), wordsOf(document.querySelector('[role=alert] + button')));
    await takeAway();
    const { choices } = await showStale();
    choices.reread();
    flushSync();
    const [strong, , , change] = rowWords('strong');
    found.push(wordsOf(region()), alertLines()[0] ?? null);
    found.push(...rowWords('junior'), strong ?? null, change ?? null);

    expectOwnTexts(language, found, 13);
  },
);

test.each(['ru', 'zh-Hans', 'ko'] as const)('in %s a row tells in its script', async (language) => {
  setLocale(language);

  const { models } = await showReady();
  opener('strong').click();
  flushSync();
  const found = told();
  await models.give(0, ok([]));
  found.push(...told());
  await takeAway();
  const { sets } = await showOpen();
  const [, filterLabel] = labels();
  type(filterLabel ?? '', 'giant');
  found.push(...told());
  const [, save, , clear] = row('strong').querySelectorAll('button');
  save?.click();
  flushSync();
  found.push(...told());
  await sets.give(0, REFUSED);
  clear?.click();
  flushSync();
  found.push(...told());

  expectOwnTexts(language, found, 6);
});
