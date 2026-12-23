import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
import { settle } from './decisions-page.svelte.ts';

type Question = DecisionRow['question'];

/** The words of an element, null when it is not on the page. */
export function words(element: Element | null | undefined): string | null {
  return element?.textContent?.trim() ?? null;
}

/** The words of the element of this data-probe name, or null. */
export function wordsOf(name: string, within: ParentNode = document): string | null {
  return words(within.querySelector(`[data-probe=${name}]`));
}

/** The lines the page tells of its readings and of the check. */
export function statusLines(): (string | null)[] {
  return [...document.querySelectorAll('[data-probe=decisions-status] p')].map(words);
}

/** The words of the alerts' paragraphs, without their technical details. */
export function alertLines(within: ParentNode = document): (string | null)[] {
  return [...within.querySelectorAll('[role=alert] > p')].map(words);
}

/** Each group on the page: what it asks, and its counts. */
export function groups(): (string | null)[][] {
  return [...document.querySelectorAll('summary')]
    .filter((head) => head.closest('[data-probe=group]') === head.parentElement)
    .map((head) => [...head.querySelectorAll('h2, span')].map(words));
}

/** The group of this question, the first of its languages, which must be on the page. */
export function groupOf(question: Question): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-probe=group][data-value=${question}]`);
  if (found === null) {
    throw new Error(`The page has no group of the question ${question}.`);
  }
  return found;
}

/** The heading of a group, which opens and closes it. */
export function headOf(question: Question): HTMLElement | null {
  return groupOf(question).querySelector('summary');
}

/** Opens a group that is closed, or closes one that is open. */
export async function turn(question: Question): Promise<void> {
  headOf(question)?.click();
  await settle();
}

/** The rows of a group, in order. */
export function rowsOf(question: Question): HTMLElement[] {
  return [...groupOf(question).querySelectorAll<HTMLElement>('[data-probe=decision]')];
}

/** The rows of a group by the names of whom they are about. */
export function subjects(question: Question): (string | null)[] {
  return rowsOf(question).map((row) => wordsOf('subject', row));
}

export function control(name: string, within: ParentNode = document): HTMLButtonElement | null {
  return within.querySelector<HTMLButtonElement>(`button[data-probe=${name}]`);
}

/** Puts the focus on the button of this data-probe name and presses it, as a click or a key does. */
export async function press(name: string, within: ParentNode = document): Promise<void> {
  const found = control(name, within);
  if (found === null) {
    throw new Error(`The page has no button ${name}.`);
  }
  found.focus();
  found.click();
  await settle();
}
