import { flushSync } from 'svelte';

/** Lets every answer given so far reach the state and the page. */
export async function settle(): Promise<void> {
  // A macrotask runs after every promise reaction queued so far.
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  flushSync();
}

/** The element of this data-probe name, or null. */
export function probe(name: string, within: ParentNode = document): HTMLElement | null {
  return within.querySelector<HTMLElement>(`[data-probe=${name}]`);
}

/** The words of an element, null when it is not on the page. */
export function wordsOf(element: Element | null): string | null {
  return element?.textContent?.trim() ?? null;
}
