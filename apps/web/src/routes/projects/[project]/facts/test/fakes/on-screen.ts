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
        parts.push(words(next));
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

/** Puts the focus on a button of the row and presses it, as a click or a key does. */
export async function press(id: string, name: string): Promise<void> {
  const found = button(id, name);
  if (found === null) {
    throw new Error(`The row has no button ${name}.`);
  }
  found.focus();
  found.click();
  await settle();
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** The fields of the row's form, in order; none while it is not open. */
export function formFields(id: string): Field[] {
  return [...rowOf(id).querySelectorAll<Field>('form :is(input, textarea, select)')];
}

/** Types into a field of the row's form, or chooses in it. */
export async function type(id: string, name: string, text: string): Promise<void> {
  const found = formFields(id).find((field) => field.name === name);
  if (found === undefined || found.matches(':disabled, [readonly]')) {
    throw new Error(`The field ${name} takes nothing.`);
  }
  found.focus();
  found.value = text;
  const event = found instanceof HTMLSelectElement ? 'change' : 'input';
  found.dispatchEvent(new Event(event, { bubbles: true }));
  await settle();
}
