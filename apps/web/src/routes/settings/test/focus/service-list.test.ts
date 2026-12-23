// @vitest-environment happy-dom
import { mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import type { Trouble } from '../../../../lib/types/trouble.ts';
import ServiceList from '../../components/service-list.svelte';
import { createServices } from '../../tools/services.svelte.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { button, press, textField, type } from '../fakes/controls.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { probe, settle, wordsOf } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

// A failure without technical details, and one with them.
const TIMEOUT = failed({ kind: 'timeout' });
const REFUSED = refused(500, 'server.unexpected');
const NOT_FOUND = refused(404, 'service.not_found');

const FIRST = card({ id: FIRST_ID, name: 'First' });
const SECOND = card({ id: SECOND_ID, name: 'Second' });

let mounted: Record<string, unknown> | null = null;

// The list with two services over stand-in doors.
async function showReady() {
  const held = heldDoors();
  const services = createServices(held.doors);
  mounted = mount(ServiceList, { target: document.body, props: { services } });
  services.load();
  await held.lists.give(0, ok([FIRST, SECOND]));
  return held;
}

// The same list, which could not be read again after a check with no result.
async function showStale(reason: Trouble) {
  const held = await showReady();
  press('Check', cardAt(0));
  await held.checks.give(0, TIMEOUT);
  await held.lists.give(1, reason);
  return held;
}

// The list with the key form of the first service open and a key typed in it.
async function showTyped() {
  const held = await showReady();
  press('Replace key', cardAt(0));
  type('New key', 'a-key');
  return held;
}

function found<T>(element: T | null | undefined, name: string): T {
  if (!element) {
    throw new Error(`the page shows no ${name}`);
  }
  return element;
}

// The card in this place, the first being 0.
function cardAt(index: number): HTMLElement {
  return found(document.querySelectorAll('article')[index], `card ${index}`);
}

function cardNames(): (string | null)[] {
  return [...document.querySelectorAll('article > h3')].map(wordsOf);
}

function goneLines(): (string | null)[] {
  return [...document.querySelectorAll('[data-probe=service-gone]')].map(wordsOf);
}

// What opens the technical details of this block of the page.
function summaryOf(block: string): HTMLElement {
  return found(probe(block)?.querySelector('summary'), `technical details of ${block}`);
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
function expectOnHeading(): void {
  const heading = document.querySelector('h2');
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

describe('the heading takes the focus', () => {
  test.each([
    { what: '"Try again"', of: () => probe('services-reread') },
    { what: 'the technical details', of: () => summaryOf('services-stale') },
  ])('when a reading after a check takes $what of the old list away', async ({ of }) => {
    const { checks, lists } = await showStale(REFUSED);
    focusOn(of());

    press('Check', cardAt(1));
    await checks.give(1, ok(SECOND));
    await lists.give(2, ok([FIRST, SECOND]));

    expect(probe('services-stale')).toBeNull();
    expectOnHeading();
  });

  test('when the next failure of the old list has no technical details', async () => {
    const { lists } = await showStale(REFUSED);
    focusOn(summaryOf('services-stale'));

    press('Try again');
    await lists.give(2, TIMEOUT);

    expect(probe('technical-details')).toBeNull();
    expect(probe('services-reread')).not.toBeNull();
    expectOnHeading();
  });

  test('when a pressed "Check" finds that its service is gone', async () => {
    const { checks } = await showReady();
    pressFocused('Check', cardAt(0));

    await checks.give(0, NOT_FOUND);

    expect(cardNames()).toEqual(['Second']);
    expectOnHeading();
  });

  test('when a reading drops the card whose "Check" has it', async () => {
    const { checks, lists } = await showReady();
    focusOn(button('Check', cardAt(0)));

    press('Check', cardAt(1));
    await checks.give(0, TIMEOUT);
    await lists.give(1, ok([SECOND]));

    expect(cardNames()).toEqual(['Second']);
    expectOnHeading();
  });

  test('when a new check takes the note of a card away with its technical details', async () => {
    const { checks } = await showReady();
    press('Check', cardAt(0));
    await checks.give(0, REFUSED);
    focusOn(summaryOf('service-note'));

    press('Check', cardAt(0));
    await settle();

    expect(probe('service-note')).toBeNull();
    expectOnHeading();
  });

  test('when a key got no answer and the list comes without its service', async () => {
    const { keys, lists } = await showTyped();
    pressFocused('Save and check');
    await keys.give(0, TIMEOUT);
    expect(document.activeElement).toBe(button('Save and check'));

    await lists.give(1, ok([SECOND]));

    expect(cardNames()).toEqual(['Second']);
    expect(goneLines()).toEqual(['The service First is no longer there']);
    expectOnHeading();
  });

  test('when a reading drops the card whose key is typed', async () => {
    const { checks, lists } = await showTyped();
    focusOn(textField('New key'));

    press('Check', cardAt(1));
    await checks.give(0, TIMEOUT);
    await lists.give(1, ok([SECOND]));

    expect(cardNames()).toEqual(['Second']);
    expectOnHeading();
  });

  test('when a deleted service was gone already, while the list is still read', async () => {
    const { lists, removes } = await showReady();
    pressFocused('Delete', cardAt(0));
    // A person's next press comes when the page has settled.
    await settle();
    focusOn(probe('delete-confirm')).click();
    await settle();
    expect(document.activeElement).toBe(button('Delete', cardAt(0)));

    await removes.give(0, NOT_FOUND);

    expect(lists.count).toBe(2);
    expect(cardNames()).toEqual(['Second']);
    expectOnHeading();
  });
});

describe('a pressed "Try again" of the old list', () => {
  async function showRereading() {
    const held = await showStale(TIMEOUT);
    pressFocused('Try again');
    return held;
  }

  test('gives the focus to nothing when the user took it off the page', async () => {
    const { lists } = await showRereading();
    probe('services-reread')?.blur();

    await lists.give(2, ok([FIRST, SECOND]));

    expect(probe('services-stale')).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  test('leaves the focus where the user moved it', async () => {
    const { lists } = await showRereading();
    const moved = focusOn(button('Check', cardAt(1)));

    await lists.give(2, ok([FIRST, SECOND]));

    expect(probe('services-stale')).toBeNull();
    expect(document.activeElement).toBe(moved);
  });

  test('keeps the focus when the reading fails again', async () => {
    const { lists } = await showRereading();

    await lists.give(2, TIMEOUT);

    expect(probe('services-stale')).not.toBeNull();
    expect(document.activeElement).toBe(probe('services-reread'));
  });
});

test('the key button takes the focus of the key field when the question takes the form away', async () => {
  await showTyped();
  focusOn(textField('New key'));

  press('Delete', cardAt(0));
  await settle();

  expect(textField('New key')).toBeNull();
  expect(probe('delete-question')).not.toBeNull();
  expect(document.activeElement).toBe(button('Replace key', cardAt(0)));
});
