import { settle } from './facts-page.svelte.ts';

/** The words of an element, null when it is not on the page. */
export function words(element: Element | null): string | null {
  return element?.textContent?.trim() ?? null;
}

/** The words of the element of this data-probe name, or null. */
export function wordsOf(name: string, within: ParentNode = document): string | null {
  return words(within.querySelector(`[data-probe=${name}]`));
}

/** The words of the alert's paragraphs, without its technical details. */
export function alertLines(within: ParentNode = document): (string | null)[] {
  return [...within.querySelectorAll('[role=alert] > p')].map(words);
}

/**
 * The rows of one kind of facts, in order: what stands above the values of each, and its values,
 * each as "label: value: who set it".
 */
export function rows(kind: 'character' | 'term' | 'address') {
  return [...document.querySelectorAll(`[data-probe=${kind}]`)].map((row) => ({
    head: [...row.querySelectorAll('p')].map(words),
    values: [...row.querySelectorAll('dt')].map((label) => {
      const parts = [words(label)];
      let next = label.nextElementSibling;
      while (next?.tagName === 'DD') {
        parts.push(words(next.querySelector('[data-probe=set-by]') ?? next));
        next = next.nextElementSibling;
      }
      return parts.join(': ');
    }),
  }));
}

export function retry(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('[data-probe=read-again]');
}

/** Puts the focus on "Try again" and presses it, as a click or a key does. */
export async function pressRetry(): Promise<void> {
  retry()?.focus();
  retry()?.click();
  await settle();
}

/** The row of the fact of this id, which must be on the page. */
export function rowOf(id: string): HTMLElement {
  const found = document.getElementById(`fact-${id}`);
  if (found === null) {
    throw new Error(`The fact ${id} is not on the page.`);
  }
  return found;
}

/** The button of the row with these words, or null. */
export function button(id: string, name: string): HTMLButtonElement | null {
  return [...rowOf(id).querySelectorAll('button')].find((found) => words(found) === name) ?? null;
}

async function pressOn(found: HTMLButtonElement | null, name: string): Promise<void> {
  if (found === null) {
    throw new Error(`The row has no button ${name}.`);
  }
  found.focus();
  found.click();
  await settle();
}

/** Puts the focus on a button of the row and presses it, as a click or a key does. */
export async function press(id: string, name: string): Promise<void> {
  await pressOn(button(id, name), name);
}

/** What a screen reader calls an element that is named by others. */
function nameOf(element: Element): string {
  const ids = element.getAttribute('aria-labelledby')?.split(' ') ?? [];
  return ids.map((id) => words(document.getElementById(id))).join(' ');
}

/** The buttons of the row that say a value is right, by the names a screen reader gives them. */
export function confirmButtons(id: string): Map<string, HTMLButtonElement> {
  const found = rowOf(id).querySelectorAll<HTMLButtonElement>('[data-probe=confirm-value]');
  return new Map([...found].map((element) => [nameOf(element), element]));
}

/** Says that the value under this label is right, by its button. */
export async function confirm(id: string, label: string): Promise<void> {
  const name = `${label} This is right`;
  await pressOn(confirmButtons(id).get(name) ?? null, name);
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** The fields of the row's form, in order; none while it is not open. */
export function formFields(id: string): Field[] {
  return [...rowOf(id).querySelectorAll<Field>('form :is(input, textarea, select)')];
}

/** What a field of a form holds: its text, or whether its mark stands. */
export function heldIn(field: Field): string | boolean {
  return field.type === 'checkbox' && 'checked' in field ? field.checked : field.value;
}

function fieldNamed(id: string, name: string): Field {
  const found = formFields(id).find((field) => field.name === name);
  if (found === undefined || found.matches(':disabled, [readonly]')) {
    throw new Error(`The field ${name} takes nothing.`);
  }
  found.focus();
  return found;
}

/** Sets a mark of the row's form, or takes it off. */
export async function turn(id: string, name: string): Promise<void> {
  fieldNamed(id, name).click();
  await settle();
}

/** Types into a field of the row's form, or chooses in it. */
export async function type(id: string, name: string, text: string): Promise<void> {
  const found = fieldNamed(id, name);
  found.value = text;
  const event = found instanceof HTMLSelectElement ? 'change' : 'input';
  found.dispatchEvent(new Event(event, { bubbles: true }));
  await settle();
}
