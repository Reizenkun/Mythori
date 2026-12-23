import { flushSync, mount, unmount } from 'svelte';
import Page from '../../+page.svelte';
import { PROJECT_ID } from './decisions.ts';

let mounted: Record<string, unknown> | null = null;

/** Takes the page away, when one is there. */
export async function takeAway(): Promise<void> {
  if (mounted !== null) {
    const page = mounted;
    mounted = null;
    await unmount(page);
  }
}

/** Lets every answer given so far reach the page. */
export async function settle(): Promise<void> {
  // A macrotask runs after every promise reaction queued so far.
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  flushSync();
}

/**
 * Puts the page of the project into the document. A change of the props it gives reaches the page,
 * as SvelteKit's do when the address changes.
 */
export async function show() {
  const props = $state({ params: { project: PROJECT_ID }, data: { projectId: PROJECT_ID } });
  mounted = mount(Page, { target: document.body, props });
  await settle();
  return props;
}
