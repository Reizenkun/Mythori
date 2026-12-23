import { pass } from './clock.ts';

/** The element of this data-probe name, or null. */
export function probe(name: string, within: ParentNode = document): HTMLElement | null {
  return within.querySelector<HTMLElement>(`[data-probe=${name}]`);
}

/** The words of an element, null when it is not on the page. */
export function words(element: Element | null): string | null {
  return element?.textContent?.trim() ?? null;
}

/** The words of an alert's paragraphs, without its technical details. */
export function alertLines(name: string, within: ParentNode = document): (string | null)[] {
  return [...within.querySelectorAll(`[data-probe=${name}][role=alert] > p`)].map(words);
}

/** The first button with these words, or null. */
export function button(name: string, within: ParentNode = document): HTMLButtonElement | null {
  return [...within.querySelectorAll('button')].find((found) => words(found) === name) ?? null;
}

/** Puts the focus on a button and presses it, as a click or a key does. */
export async function press(name: string, within: ParentNode = document): Promise<void> {
  const found = button(name, within);
  if (found === null || found.disabled) {
    throw new Error(`no button to press: ${name}`);
  }
  found.focus();
  found.click();
  await pass(0);
}

/** The rows of the lines, in order. */
export function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-probe=line]')];
}

/** The row of the line with this number, which must be on the page. */
export function row(number: number): HTMLElement {
  const found = rows().find(({ dataset }) => dataset.value === String(number));
  if (found === undefined) {
    throw new Error(`The line ${number} is not on the page.`);
  }
  return found;
}
