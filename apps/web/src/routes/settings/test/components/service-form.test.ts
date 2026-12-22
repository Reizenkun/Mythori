// @vitest-environment happy-dom
import { serviceKind } from '@mythori/shared/schemas/model-services.ts';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import ServiceForm from '../../components/service-form.svelte';
import ServiceList from '../../components/service-list.svelte';
import { createServices } from '../../tools/services.svelte.ts';
import type { Services } from '../../types/services.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { probe, settle, wordsOf } from '../fakes/on-screen.ts';
import { card, SECOND_ID } from '../fakes/service-cards.ts';
import {
  addButton,
  chooseKind,
  field,
  formStatus,
  kindList,
  labelTexts,
  pressAdd,
  pressEnter,
  typeInto,
} from '../fakes/service-form.ts';

const TIMEOUT = failed({ kind: 'timeout' });
const UNREACHABLE = failed({ kind: 'unreachable' });
const REFUSED = refused(422, 'request.invalid');
const UNPROTECTED = 'Data sent to this address is not protected';
const OUTSIDE = 'http://192.168.1.20:8080/v1';
const ADDED = card({ id: SECOND_ID, name: 'Added' });

let mounted: Record<string, unknown> | null = null;

// The form in its list, over stand-in doors.
async function showReady() {
  const held = heldDoors();
  const services = createServices(held.doors);
  mounted = mount(ServiceList, { target: document.body, props: { services } });
  services.load();
  await held.lists.give(0, ok([card()]));
  return held;
}

// The form alone, over services in one state with nothing behind them.
function showOver(changes: Partial<Services>): void {
  const services: Services = {
    list: { step: 'ready', services: [] },
    busy: {},
    notes: {},
    gone: [],
    stale: null,
    isReading: false,
    isAdding: false,
    load: async () => {},
    add: async () => ({ kind: 'busy' }),
    check: async () => {},
    replaceKey: async () => 'busy',
    remove: async () => {},
    reread: async () => {},
    stop: () => {},
    ...changes,
  };
  mounted = mount(ServiceForm, { target: document.body, props: { services } });
  flushSync();
}

async function takeAway(): Promise<void> {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
}

function faultLines(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-probe=fault]')];
}

function faults(): (string | undefined)[] {
  return faultLines().map((line) => line.dataset.value);
}

function troubleLines(): (string | null)[] {
  return [...document.querySelectorAll('[data-probe=add-trouble] > p')].map(wordsOf);
}

function isWarned(): boolean {
  return [...document.querySelectorAll('form p')].some((line) => wordsOf(line) === UNPROTECTED);
}

// What every field on the form holds, from its top.
function typed(): string[] {
  return [...document.querySelectorAll<HTMLInputElement>('form input')].map(({ value }) => value);
}

function fillNamed(): void {
  typeInto('Name', 'Added');
  typeInto('Key', 'a-key');
}

// The form after a good add, with the region it tells of it in.
async function showAdded() {
  const held = await showReady();
  const region = document.querySelector('form [role=status]');
  fillNamed();
  pressAdd();
  await held.adds.give(0, ok(ADDED));
  return { ...held, region };
}

beforeEach(() => {
  setLocale('en');
});

afterEach(takeAway);

describe('the form', () => {
  test('is not there while the list loads or failed', async () => {
    const { doors, lists } = heldDoors();
    const services = createServices(doors);
    mounted = mount(ServiceList, { target: document.body, props: { services } });
    services.load();
    flushSync();
    expect(document.querySelector('form')).toBeNull();

    await lists.give(0, TIMEOUT);
    expect(document.querySelector('form')).toBeNull();
    services.load();
    await lists.give(1, ok([]));

    expect(document.querySelector('form')).not.toBeNull();
  });

  test('offers the five kinds', async () => {
    await showReady();

    expect([...kindList().options].map(wordsOf)).toEqual([
      'Anthropic',
      'OpenAI',
      'Google',
      'OpenRouter',
      'Other service',
    ]);
  });

  test.each(serviceKind.options)('asks for an address only when it needs one: %s', async (kind) => {
    await showReady();

    chooseKind(kind);

    expect(kindList().value).toBe(kind);
    expect(labelTexts().includes('Address')).toBe(kind === 'openai-compatible');
  });

  test('empties the key when the kind changes, and keeps the name', async () => {
    await showReady();
    fillNamed();

    chooseKind('openai');

    expect(field('Key').value).toBe('');
    expect(field('Name').value).toBe('Added');
  });

  test('does not have the window send it', async () => {
    await showReady();
    const event = new Event('submit', { cancelable: true, bubbles: true });

    document.querySelector('form')?.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });
});

describe('the faults', () => {
  test.each([
    {
      kind: 'anthropic',
      told: [
        { fault: 'name', text: 'Enter a name for the service', label: 'Name' },
        { fault: 'key_missing', text: 'Enter the key', label: 'Key' },
      ],
    },
    {
      kind: 'openai-compatible',
      told: [
        { fault: 'name', text: 'Enter a name for the service', label: 'Name' },
        {
          fault: 'address',
          text: 'Enter the address, starting with http:// or https://',
          label: 'Address',
        },
      ],
    },
  ] as const)('of an empty form of $kind are told under their fields', async ({ kind, told }) => {
    const { adds } = await showReady();
    chooseKind(kind);

    pressAdd();
    await settle();

    const shown = faultLines().map((line) => ({
      fault: line.dataset.value,
      text: wordsOf(line),
      label: wordsOf(line.previousElementSibling),
    }));
    expect(shown).toEqual(told);
    expect(faultLines().every((line) => line.getAttribute('role') === 'alert')).toBe(true);
    expect(adds.count).toBe(0);
    expect(troubleLines()).toEqual([]);
  });

  test('of the key and of no field have their places too', async () => {
    showOver({ add: async () => ({ kind: 'invalid', faults: ['key_form', 'other'] }) });

    pressAdd();
    await settle();

    const [ofKey, other] = faultLines();
    expect(faults()).toEqual(['key_form', 'other']);
    expect(ofKey?.previousElementSibling?.contains(field('Key'))).toBe(true);
    expect(other?.nextElementSibling).toBe(addButton());
  });

  test('go when the next draft is sent, and what was typed stays', async () => {
    const { adds, drafts } = await showReady();
    typeInto('Name', 'Added');
    pressAdd();
    await settle();
    expect(faults()).toEqual(['key_missing']);
    expect(typed()).toEqual(['Added', '']);

    typeInto('Key', 'a-key');
    pressAdd();
    await settle();

    expect(faults()).toEqual([]);
    expect(adds.count).toBe(1);
    expect(drafts).toEqual([{ name: 'Added', kind: 'anthropic', baseUrl: null, apiKey: 'a-key' }]);
  });
});

test('a change of the kind takes the faults of the kind before it', async () => {
  await showReady();
  typeInto('Name', 'Added');
  pressAdd();
  await settle();
  expect(faults()).toEqual(['key_missing']);

  chooseKind('openai-compatible');

  expect(faults()).toEqual([]);
});

describe('the warning of an address that protects nothing', () => {
  test.each([
    { address: OUTSIDE, isShown: true },
    { address: ` ${OUTSIDE} `, isShown: true },
    { address: 'http://127.0.0.1:8080/v1', isShown: false },
    { address: 'https://192.168.1.20/v1', isShown: false },
    { address: '', isShown: false },
    { address: '   ', isShown: false },
    { address: 'h', isShown: false },
    { address: 'https:', isShown: false },
    { address: 'https://', isShown: false },
    { address: 'models.example/v1', isShown: false },
    { address: '127.0.0.1:8080', isShown: false },
    { address: 'localhost:8080', isShown: false },
    { address: 'http://user:pw@host', isShown: false },
  ])('"$address": $isShown', async ({ address, isShown }) => {
    await showReady();
    chooseKind('openai-compatible');

    typeInto('Address', address);

    expect(isWarned()).toBe(isShown);
  });

  test('leaves an address that is none to its fault', async () => {
    await showReady();
    chooseKind('openai-compatible');
    typeInto('Name', 'Added');
    typeInto('Address', 'models.example/v1');

    pressAdd();
    await settle();

    expect(faults()).toEqual(['address']);
    expect(isWarned()).toBe(false);
  });

  test('is not shown for a kind that does not send the address', async () => {
    await showReady();
    chooseKind('openai-compatible');
    typeInto('Address', OUTSIDE);
    expect(isWarned()).toBe(true);

    chooseKind('anthropic');

    expect(isWarned()).toBe(false);
  });
});

describe('a send', () => {
  test('holds the form and is told in a region that stays', async () => {
    const { adds } = await showReady();
    chooseKind('openai-compatible');
    fillNamed();
    typeInto('Address', OUTSIDE);
    const region = document.querySelector('form [role=status]');
    expect(region?.childElementCount).toBe(0);
    const isHeld = () => ({
      fields: [field('Name'), field('Address'), field('Key')].map(({ readOnly }) => readOnly),
      kinds: kindList().disabled,
    });

    pressAdd();

    expect(isHeld()).toEqual({ fields: [true, true, true], kinds: true });
    expect(formStatus()).toBe('Adding the service');
    expect(typed()).toEqual(['Added', OUTSIDE, 'a-key']);
    await adds.give(0, REFUSED);
    expect(isHeld()).toEqual({ fields: [false, false, false], kinds: false });
    expect(region?.isConnected).toBe(true);
    expect(region?.childElementCount).toBe(0);
  });

  test('leaves the button in use for the keyboard, and is not sent twice', async () => {
    const { adds } = await showReady();
    fillNamed();
    const button = addButton();
    expect(button.getAttribute('aria-disabled')).toBeNull();

    pressAdd();
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    pressAdd();
    pressEnter();
    await settle();
    expect(adds.count).toBe(1);
    expect(formStatus()).toBe('Adding the service');
    await adds.give(0, REFUSED);

    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBeNull();
    expect(troubleLines()[0]).toBe('The service was not added');
  });

  test('that is out has the form ask for no other', async () => {
    const add = vi.fn<Services['add']>(async () => ({ kind: 'busy' }));
    showOver({ isAdding: true, add });
    fillNamed();

    pressAdd();
    pressEnter();
    await settle();

    expect(add).not.toHaveBeenCalled();
  });

  test('that was refused says so and keeps every field', async () => {
    const { adds } = await showReady();
    fillNamed();
    pressAdd();

    await adds.give(0, REFUSED);

    expect(probe('add-trouble')?.getAttribute('role')).toBe('alert');
    expect(troubleLines()).toEqual([
      'The service was not added',
      'The data service refused the request',
    ]);
    const detail = document.querySelector<HTMLElement>(
      '[data-probe=add-trouble] [data-probe=technical-detail]',
    );
    expect(wordsOf(detail)).toBe('request.invalid');
    expect(detail?.lang).toBe('en');
    expect(typed()).toEqual(['Added', 'a-key']);
  });

  test('that got no answer tells its end once the list was read again', async () => {
    const { adds, lists } = await showReady();
    fillNamed();
    pressAdd();

    await adds.give(0, TIMEOUT);
    expect(formStatus()).toBe('Adding the service');
    expect(troubleLines()).toEqual([]);
    await lists.give(1, ok([card(), ADDED]));

    expect(formStatus()).toBe('');
    expect(troubleLines()).toEqual([
      'The service may have been added. See the list',
      'The data service did not answer in 30 seconds',
    ]);
    expect(probe('technical-details')).toBeNull();
    expect(typed()).toEqual(['Added', 'a-key']);
  });

  test('that got no answer, and no list after it, tells its own reason', async () => {
    const { adds, lists } = await showReady();
    fillNamed();
    pressAdd();

    await adds.give(0, UNREACHABLE);
    await lists.give(1, TIMEOUT);

    expect(troubleLines()).toEqual([
      'The service may have been added. See the list',
      'No connection to the data service',
    ]);
    expect(typed()).toEqual(['Added', 'a-key']);
  });

  test('in doubt stays told when the kind changes', async () => {
    const { adds, lists } = await showReady();
    fillNamed();
    pressAdd();
    await adds.give(0, UNREACHABLE);
    await lists.give(1, ok([card()]));

    chooseKind('openai');

    expect(troubleLines()[0]).toBe('The service may have been added. See the list');
  });

  test('that added the service empties the fields and shows it last, being checked', async () => {
    const { adds } = await showReady();
    chooseKind('openai-compatible');
    fillNamed();
    typeInto('Address', OUTSIDE);
    pressAdd();
    await adds.give(0, REFUSED);
    expect(troubleLines()).toHaveLength(2);

    pressAdd();
    expect(troubleLines()).toEqual([]);
    await adds.give(1, ok(ADDED));

    expect(typed()).toEqual(['', '', '']);
    expect(troubleLines()).toEqual([]);
    expect(faults()).toEqual([]);
    const cards = [...document.querySelectorAll('article')];
    expect(cards.map((article) => wordsOf(article.querySelector('h3')))).toEqual([
      'Main service',
      'Added',
    ]);
    expect(cards.map((article) => wordsOf(probe('service-busy', article)))).toEqual([
      null,
      'Checking the service',
    ]);
  });
});

describe('a good add', () => {
  test('is told in the region that was there before it, until the kind changes', async () => {
    const { region } = await showAdded();
    expect(region?.isConnected).toBe(true);
    expect(wordsOf(region)).toBe('The service was added');

    chooseKind('openai');

    expect(region?.isConnected).toBe(true);
    expect(wordsOf(region)).toBe('');
  });

  test('is told no longer while the next one is out', async () => {
    const { adds, region } = await showAdded();
    fillNamed();

    pressAdd();
    await settle();

    expect(adds.count).toBe(2);
    expect(wordsOf(region)).toBe('Adding the service');
    expect(document.body.textContent).not.toContain('The service was added');
  });

  test('is told no longer when the next one is refused for what was typed', async () => {
    const { region } = await showAdded();

    pressAdd();
    await settle();

    expect(faults()).toEqual(['name', 'key_missing']);
    expect(wordsOf(region)).toBe('');
  });
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every label is of its script',
  async (language) => {
    const { adds } = await showReady();
    chooseKind('openai-compatible');
    fillNamed();
    typeInto('Address', OUTSIDE);
    pressAdd();

    setLocale(language);
    flushSync();

    const title = document.querySelector('form')?.previousElementSibling ?? null;
    const shown = [wordsOf(title), ...labelTexts(), wordsOf(addButton()), formStatus()];
    await adds.give(0, ok(ADDED));
    shown.push(formStatus());
    expect(new Set(shown).size).toBe(8);
    for (const label of shown) {
      expect(isInScript(language, label ?? '')).toBe(true);
    }
  },
);
