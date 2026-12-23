import { settle } from './facts-page.svelte.ts';

/** The words of an element, null when it is not on the page. */
export function words(element: Element | null): string | null {
  return element?.textContent?.trim() ?? null;
}

/** The words of the element of this data-probe name, or null. */
export function wordsOf(name: string): string | null {
  return words(document.querySelector(`[data-probe=${name}]`));
}

/** The words of the alert's paragraphs, without its technical details. */
export function alertLines(): (string | null)[] {
  return [...document.querySelectorAll('[role=alert] > p')].map(words);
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
