import { flushSync, mount, unmount } from 'svelte';
import { REREAD_GAP_MS } from '../../../../../../../lib/tools/events/index.ts';
import Page from '../../+page.svelte';
import { backend } from './backend.ts';
import { pass } from './clock.ts';
import { PROJECT_ID } from './scene-lines.ts';

let mounted: Record<string, unknown> | null = null;

/**
 * Puts the page of this scene into the document. A change of the props it gives reaches the page, as
 * SvelteKit's do when the address changes.
 */
export async function show(sceneId: string) {
  const props = $state({
    params: { project: PROJECT_ID, scene: sceneId },
    data: { projectId: PROJECT_ID, sceneId },
  });
  mounted = mount(Page, { target: document.body, props });
  flushSync();
  await pass(0);
  return props;
}

/** Takes the page away, when one is there. */
export async function takeAway(): Promise<void> {
  if (mounted !== null) {
    const page = mounted;
    mounted = null;
    await unmount(page);
  }
}

/** The page of a scene with this many lines, read and shown, on a live stream, with nothing out. */
export async function opened(lineCount: number) {
  const served = backend(lineCount);
  const props = await show(served.sceneId);
  await pass(REREAD_GAP_MS);
  await served.connect();
  await pass(REREAD_GAP_MS);
  return { ...served, props };
}
