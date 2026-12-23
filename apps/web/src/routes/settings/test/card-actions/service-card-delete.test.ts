// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import { isInScript } from '../../../../lib/test/languages/is-in-script.ts';
import ServiceList from '../../components/service-list.svelte';
import { createServices } from '../../tools/services.svelte.ts';
import { failed, ok, refused } from '../fakes/api-answers.ts';
import { button, press } from '../fakes/controls.ts';
import { heldDoors } from '../fakes/held-doors.ts';
import { probe, settle, wordsOf } from '../fakes/on-screen.ts';
import { card, FIRST_ID, SECOND_ID } from '../fakes/service-cards.ts';

const TWO_CARDS = [
  card({ id: FIRST_ID, name: 'First' }),
  card({ id: SECOND_ID, name: 'Second', kind: 'openai-compatible', hasKey: false }),
];

const IN_USE_WORDS = 'Not deleted: its models were chosen for the work. Change those choices first';

let mounted: Record<string, unknown> | null = null;

// The list with two services, the first with a key and the second without, over stand-in doors.
async function showReady() {
  const held = heldDoors();
  const services = createServices(held.doors);
  mounted = mount(ServiceList, { target: document.body, props: { services } });
  services.load();
  await held.lists.give(0, ok(TWO_CARDS));
  return held;
}

// The same list with the question of this card open.
async function showAsking(index = 0) {
  const held = await showReady();
  pressFocused(deleteButton(index));
  // A person's next press comes when the page has settled.
  await settle();
  return held;
}

// The same list with the delete of the first service out.
async function showDeleting() {
  const held = await showAsking();
  pressFocused(confirm());
  await settle();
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

function cardButtons(index: number): HTMLButtonElement[] {
  return [...cardAt(index).querySelectorAll<HTMLButtonElement>(':scope > button')];
}

// The button that opens the question of a card: the one that confirms has the same word.
function deleteButton(index: number): HTMLButtonElement {
  const buttons = cardButtons(index);
  return found(
    buttons.find(({ id }) => id.endsWith('-delete')),
    'delete button',
  );
}

// A fieldset is a group to a screen reader.
function questions(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('article > fieldset')];
}

function confirm(): HTMLButtonElement {
  return found(
    document.querySelector<HTMLButtonElement>('fieldset > [data-probe=delete-confirm]'),
    'button that confirms',
  );
}

// A press by the keyboard: the button has the focus.
function pressFocused(pressed: HTMLButtonElement | null): void {
  pressed?.focus();
  pressed?.click();
  flushSync();
}

// The elements whose words name this one, in their order.
function namedBy(element: Element | undefined): (Element | null)[] {
  const ids = element?.getAttribute('aria-labelledby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id));
}

function expanded(index: number): (string | null)[] {
  return cardButtons(index).map((one) => one.getAttribute('aria-expanded'));
}

// What a screen reader and a mouse know of each button: whether it can be used.
function usability(buttons: HTMLButtonElement[]) {
  return buttons.map((one) => [one.disabled, one.getAttribute('aria-disabled')]);
}

function noteLines(): (string | null)[] {
  return [...document.querySelectorAll('[data-probe=service-note] > p')].map(wordsOf);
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

describe('the delete button of a card', () => {
  test('is named with its service', async () => {
    await showReady();

    expect([0, 1].map((index) => wordsOf(deleteButton(index)))).toEqual(['Delete', 'Delete']);
    expect(deleteButton(0).type).toBe('button');
    expect(namedBy(deleteButton(0))).toEqual([cardAt(0).querySelector('h3'), deleteButton(0)]);
    expect(namedBy(deleteButton(1))).toEqual([cardAt(1).querySelector('h3'), deleteButton(1)]);
  });

  test('opens the question, says so, and closes it by a second press', async () => {
    const { removes } = await showReady();
    expect(expanded(0)).toEqual([null, 'false', 'false']);

    pressFocused(deleteButton(0));
    expect(expanded(0)).toEqual([null, 'false', 'true']);
    expect(expanded(1)).toEqual([null, 'false', 'false']);
    expect(questions()).toHaveLength(1);
    pressFocused(deleteButton(0));
    await settle();

    expect(expanded(0)).toEqual([null, 'false', 'false']);
    expect(questions()).toEqual([]);
    expect(document.activeElement).toBe(deleteButton(0));
    expect(removes.count).toBe(0);
  });

  test('takes the place of an open key form, and the key form that of the question', async () => {
    await showReady();
    press('Replace key', cardAt(0));
    expect(document.querySelectorAll('article > form')).toHaveLength(1);

    pressFocused(deleteButton(0));
    expect(document.querySelectorAll('article > form')).toHaveLength(0);
    expect(questions()).toHaveLength(1);
    expect(expanded(0)).toEqual([null, 'false', 'true']);
    press('Replace key', cardAt(0));

    expect(document.querySelectorAll('article > form')).toHaveLength(1);
    expect(questions()).toEqual([]);
    expect(expanded(0)).toEqual([null, 'true', 'false']);
  });
});

describe('the question', () => {
  test.each([
    { index: 0, words: 'Delete this service and its key?' },
    { index: 1, words: 'Delete this service?' },
  ])('$words, in a group named by the service and by itself', async ({ index, words }) => {
    await showAsking(index);

    const question = probe('delete-question');
    expect(wordsOf(question)).toBe(words);
    expect(namedBy(questions()[0])).toEqual([cardAt(index).querySelector('h3'), question]);
    expect([...found(questions()[0], 'question').querySelectorAll('button')].map(wordsOf)).toEqual([
      'Delete',
      'Cancel',
    ]);
  });

  test('is closed by "Cancel": nothing is sent, and "Delete" has the focus', async () => {
    const { removes } = await showAsking();

    pressFocused(button('Cancel'));
    await settle();

    expect(questions()).toEqual([]);
    expect(expanded(0)).toEqual([null, 'false', 'false']);
    expect(document.activeElement).toBe(deleteButton(0));
    expect(removes.count).toBe(0);
  });

  test('stands still while the service is checked', async () => {
    const { checks, removes } = await showAsking();
    const own = [confirm(), found(button('Cancel'), 'cancel button')];
    expect(usability(own)).toEqual(Array(2).fill([false, null]));

    press('Check', cardAt(0));
    expect(usability(own)).toEqual(Array(2).fill([false, 'true']));
    pressFocused(confirm());
    pressFocused(button('Cancel'));
    await settle();
    expect(questions()).toHaveLength(1);
    expect(removes.count).toBe(0);
    await checks.give(0, ok(card({ name: 'First', status: 'ok' })));

    expect(usability(own)).toEqual(Array(2).fill([false, null]));
  });
});

describe('a delete', () => {
  test('goes to its own service once, and the card says so under the focus', async () => {
    const { checks, removes, removedIds } = await showAsking(1);
    const region = cardAt(1).querySelector('[role=status]');

    pressFocused(confirm());
    await settle();

    expect(removedIds).toEqual([SECOND_ID]);
    expect(questions()).toEqual([]);
    expect(document.activeElement).toBe(deleteButton(1));
    expect(usability(cardButtons(1))).toEqual(Array(3).fill([false, 'true']));
    expect(usability(cardButtons(0))).toEqual(Array(3).fill([false, null]));
    expect(cardAt(1).querySelector('[role=status]')).toBe(region);
    expect(wordsOf(region)).toBe('Deleting the service');
    for (const one of cardButtons(1)) {
      one.click();
    }
    flushSync();
    expect(questions()).toEqual([]);
    expect(document.querySelectorAll('article > form')).toHaveLength(0);
    expect(removes.count).toBe(1);
    expect(checks.count).toBe(0);
  });

  test('refused because of the model fields names them, and the focus stays', async () => {
    const { removes } = await showDeleting();

    await removes.give(0, refused(409, 'service.in_use', { fields: ['strong', 'junior'] }));

    expect(probe('service-note')?.getAttribute('role')).toBe('alert');
    expect(noteLines()).toEqual([IN_USE_WORDS]);
    const named = document.querySelectorAll('[data-probe=service-note] > ul > li');
    expect([...named].map(wordsOf)).toEqual(['Strong model', 'Junior model']);
    expect(document.querySelectorAll('article')).toHaveLength(2);
    expect(document.activeElement).toBe(deleteButton(0));
    expect(usability(cardButtons(0))).toEqual(Array(3).fill([false, null]));
  });

  test('refused because of fields nobody named has the sentence alone', async () => {
    const { removes } = await showDeleting();

    await removes.give(0, refused(409, 'service.in_use'));

    expect(noteLines()).toEqual([IN_USE_WORDS]);
    expect(probe('service-note')?.querySelector('ul')).toBeNull();
    expect(probe('technical-details')).toBeNull();
  });

  test('a field named twice is shown twice', async () => {
    const { removes } = await showDeleting();

    await removes.give(0, refused(409, 'service.in_use', { fields: ['strong', 'strong'] }));

    expect(document.querySelectorAll('[data-probe=service-note] li')).toHaveLength(2);
  });

  test.each([
    {
      end: 'a refusal',
      answer: refused(500, 'server.unexpected'),
      lines: ['The service was not deleted', 'The data service ran into an error'],
    },
    {
      end: 'no answer',
      answer: failed({ kind: 'timeout' }),
      lines: [
        'The service may not have been deleted. See the list',
        'The data service did not answer in 30 seconds',
      ],
    },
  ])('that ends with $end says why, and the focus stays', async ({ answer, lines }) => {
    const { lists, removes } = await showDeleting();

    await removes.give(0, answer);
    if (answer.status === 'failed') {
      await lists.give(1, ok(TWO_CARDS));
    }

    expect(noteLines()).toEqual(lines);
    expect(document.querySelectorAll('article')).toHaveLength(2);
    expect(wordsOf(cardAt(0).querySelector('[role=status]'))).toBe('Not checked yet');
    expect(document.activeElement).toBe(deleteButton(0));
  });
});

test.each(['ru', 'zh-Hans', 'ko'] as const)(
  'in %s every label of the delete is of its script',
  async (language) => {
    await showReady();
    setLocale(language);
    flushSync();

    pressFocused(deleteButton(0));
    const texts = [wordsOf(deleteButton(0)), wordsOf(probe('delete-question'))];
    texts.push(...[...document.querySelectorAll('fieldset > button')].map(wordsOf));
    pressFocused(deleteButton(1));
    texts.push(wordsOf(probe('delete-question', cardAt(1))));

    expect(texts).toHaveLength(5);
    // The button that asks and the one that confirms have one word.
    expect(new Set(texts).size).toBe(4);
    for (const text of texts) {
      expect(isInScript(language, text ?? '')).toBe(true);
    }
  },
);
