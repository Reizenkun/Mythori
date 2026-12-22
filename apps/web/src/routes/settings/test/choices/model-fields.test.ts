// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { stubFetch } from '../../../../lib/test/fakes/fake-fetch.ts';
import { fakeShell, removeFakeShell } from '../../../../lib/test/fakes/fake-shell.ts';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import ModelFields from '../../components/model-fields.svelte';
import { windowChoiceDoors } from '../../tools/choice-doors.ts';
import { createChoices } from '../../tools/choices.svelte.ts';
import type { Choices, FieldChoice } from '../../types/choices.ts';
import type { ServiceCard } from '../../types/services.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { pick, press } from '../fakes/controls.ts';
import { heldChoiceDoors } from '../fakes/held-choice-doors.ts';
import { backendModel, fiveChoices } from '../fakes/model-choices.ts';
import { probe, settle, wordsOf } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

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

let mounted: Record<string, unknown> | null = null;

function show(choices: Choices, services: ServiceCard[] | null): void {
  mounted = mount(ModelFields, { target: document.body, props: { choices, services } });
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
function showLoading(services: ServiceCard[] | null = SERVICES) {
  const held = heldChoiceDoors();
  const choices = createChoices(held.doors);
  show(choices, services);
  choices.load();
  flushSync();
  return held;
}

// The five rows, the strong model's one with a choice.
async function showReady(services: ServiceCard[] | null = SERVICES) {
  const held = showLoading(services);
  await held.lists.give(0, ok(fiveChoices(STRONG)));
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

function areDisabled(): (boolean | undefined)[] {
  const buttons = rows().map((shown) => shown.querySelector<HTMLButtonElement>(':scope > button'));
  return buttons.map((shown) => shown?.disabled);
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

function region(): Element | null {
  return document.querySelector('body > [role=status]');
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

test('the choices are told as loading in a region that stays when the words go', async () => {
  const { lists } = showLoading();
  const told = region();
  expect(wordsOf(told)).toBe('Loading the chosen models');
  expect(rows()).toEqual([]);

  await lists.give(0, ok(fiveChoices()));

  expect(told?.isConnected).toBe(true);
  expect(told?.childElementCount).toBe(0);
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

  press('Try again');
  expect(alertLines()).toEqual([]);
  expect(wordsOf(region())).toBe('Loading the chosen models');
  await lists.give(1, ok(fiveChoices()));

  expect(rows()).toHaveLength(5);
});

test('without the list of services a row has the model alone, and nothing is changed', async () => {
  await showReady(null);

  expect(rowWords('strong')).toEqual(['Strong model', 'vendor/large', 'Change']);
  expect(areDisabled()).toEqual(ALL_DISABLED);
  expect(lines()).toEqual([]);
});

test('without a service a line says so, and nothing is changed', async () => {
  await showReady([]);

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
  const { models, sets } = await showReady();
  press('Change', row('strong'));
  await models.give(0, ok([{ id: 'vendor/large', name: null }]));

  press('Save');
  expect(areDisabled()).toEqual(ALL_DISABLED);
  await sets.give(0, failed({ kind: 'timeout' }));

  expect(areDisabled()).toEqual(ALL_ENABLED);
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
  show(choices, SERVICES);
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

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every label is of its script',
  async (language) => {
    setLocale(language);

    const { lists } = showLoading([]);
    const found = [wordsOf(region()), ...lines()];
    await lists.give(0, failed({ kind: 'unreachable' }));
    found.push(...alertLines(), wordsOf(document.querySelector('[role=alert] + button')));
    await takeAway();
    await showReady([]);
    const [strong, , change] = rowWords('strong');
    found.push(...rowWords('junior'), strong ?? null, change ?? null);

    expect(new Set(found).size).toBe(10);
    for (const words of found) {
      expect(isInScript(language, words ?? '')).toBe(true);
    }
  },
);
