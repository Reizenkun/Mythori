import type { FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
import { flushSync, mount, unmount } from 'svelte';
import { stubFetch } from '../../../../../../lib/test/fakes/fake-fetch.ts';
import Page from '../../+page.svelte';
import { changesOf, PROJECT_ID } from './facts.ts';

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
 * Puts the page of the project into the document. A change of the props it gives reaches the page, as
 * SvelteKit's do when the address changes.
 */
export async function show() {
  const props = $state({ params: { project: PROJECT_ID }, data: { projectId: PROJECT_ID } });
  mounted = mount(Page, { target: document.body, props });
  await settle();
  return props;
}

/**
 * The page over a backend whose facts the test gives, the first request for them being out. The
 * facts have no changes: a request for these is answered at once, and is not among the calls.
 */
export async function opened() {
  const answers: PromiseWithResolvers<Response>[] = [];
  const calls: ReturnType<typeof stubFetch> = [];
  stubFetch((call) => {
    if (call.url.endsWith('/changes')) {
      return Response.json(changesOf());
    }
    calls.push(call);
    const answer = Promise.withResolvers<Response>();
    answers.push(answer);
    return answer.promise;
  });
  const props = await show();
  const respond = async (index: number, response: Response): Promise<void> => {
    answers[index]?.resolve(response);
    await settle();
  };
  return {
    calls,
    props,
    /** Answers one request with facts, the first request being 0. */
    give: (index: number, answer: FactsAnswer): Promise<void> =>
      respond(index, Response.json(answer)),
    /** Refuses one request, the first being 0. */
    refuse: (index: number, httpStatus: number, code: string): Promise<void> =>
      respond(index, Response.json({ error: { code } }, { status: httpStatus })),
  };
}

/** The page with these facts read and shown. */
export async function openedWith(answer: FactsAnswer) {
  const page = await opened();
  await page.give(0, answer);
  return page;
}
