import { flushSync } from 'svelte';

/** Lets every answer given so far reach the state and the page. */
export async function settle(): Promise<void> {
  // A macrotask runs after every promise reaction queued so far.
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  flushSync();
}

export function probe(name: string, within: ParentNode = document): HTMLElement | null {
  return within.querySelector<HTMLElement>(`[data-probe=${name}]`);
}

export function wordsOf(element: Element | null): string | null {
  return element?.textContent?.trim() ?? null;
}
