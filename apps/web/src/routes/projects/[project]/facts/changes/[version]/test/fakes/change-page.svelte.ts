import type {
  ChangeAnswer,
  ChangeDetails,
  ChangeLine,
  ChangeLinesAnswer,
  FactsAnswer,
} from '@mythori/shared/types/project/facts-api.ts';
import { flushSync, mount, unmount } from 'svelte';
import { stubFetch } from '../../../../../../../../lib/test/fakes/fake-fetch.ts';
import Page from '../../+page.svelte';

export const PROJECT_ID = '019a4d6e-2f00-7000-8000-000000000001';

const FACTS_URL = `http://127.0.0.1:4100/api/projects/${PROJECT_ID}/facts`;
const CHANGE_URL = `${FACTS_URL}/changes/5`;

type Route = (url: string) => Response | Promise<Response>;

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

/** An id of its own for each number. */
export function idOf(number: number): string {
  return `019a4d6e-2f00-7000-9000-${String(number).padStart(12, '0')}`;
}

/** A human's change of a term, which touches three lines. */
export function changeOf(fields: Partial<ChangeDetails> = {}): ChangeDetails {
  return {
    version: 5,
    at: Date.UTC(2026, 11, 23, 12),
    changedBy: 'human',
    rows: [
      {
        changeId: idOf(1),
        factId: idOf(2),
        fact: 'term',
        label: 'original term',
        sceneId: null,
        language: 'pt-BR',
        before: { target: 'before' },
        after: { target: 'after' },
      },
    ],
    lines: 3,
    waiting: 2,
    waitingKept: 1,
    severalBearers: 0,
    ...fields,
  };
}

/** A line of the first scene with a model's translation that does not wait. */
export function lineOf(position: number, fields: Partial<ChangeLine> = {}): ChangeLine {
  return {
    lineId: idOf(1_000 + position),
    sceneId: idOf(10),
    sceneKey: 'scene_1',
    sceneTitle: 'First scene',
    position,
    speaker: null,
    source: `original ${position}`,
    text: `translation ${position}`,
    lastChangedBy: 'model',
    isWaiting: false,
    ...fields,
  };
}

/** The project's facts: two characters, by the numbers of their ids. */
function factsOf(project: ChangeAnswer['project']): FactsAnswer {
  const characters = [20, 21].map((number) => ({
    id: idOf(number),
    sourceName: `original name ${number}`,
    aliases: [],
    isSpeaker: true,
    isRole: false,
    gender: null,
    description: null,
    name: null,
    manner: null,
    note: null,
    humanFields: [],
  }));
  return { project, language: 'pt-BR', version: 5, characters, terms: [], addresses: [] };
}

export function refusal(httpStatus: number, code: string): Response {
  return Response.json({ error: { code } }, { status: httpStatus });
}

/**
 * The page of the fifth version's change over a backend with it and its lines. A test may put
 * another answer in place of a route's own. A change of the props reaches the page, as SvelteKit's
 * do when the address changes.
 */
export async function show(change: ChangeDetails, lines: readonly ChangeLine[]) {
  const project = {
    id: PROJECT_ID,
    name: 'First game',
    sourceLanguage: 'ja',
    targetLanguages: ['pt-BR'],
  };
  const answer: ChangeAnswer = { project, language: 'pt-BR', change };
  const ownChange: Route = () => Response.json(answer);
  const ownLines: Route = (url) => {
    const asked = new URL(url).searchParams;
    const [from, to] = [Number(asked.get('from')), Number(asked.get('to'))];
    const window: ChangeLinesAnswer = { language: 'pt-BR', lines: lines.slice(from, to) };
    return Response.json(window);
  };
  const ownFacts: Route = () => Response.json(factsOf(project));
  const routes = { change: ownChange, lines: ownLines, facts: ownFacts };
  const calls = stubFetch(({ url }) => {
    if (url === CHANGE_URL) {
      return routes.change(url);
    }
    if (url.startsWith(`${CHANGE_URL}/lines?`)) {
      return routes.lines(url);
    }
    if (url === FACTS_URL) {
      return routes.facts(url);
    }
    throw new Error(`This backend has no route ${url}`);
  });
  const params = { project: PROJECT_ID, version: '5' };
  const props = $state({ params, data: { projectId: PROJECT_ID, version: '5', from: 0 } });
  return {
    routes,
    ownChange,
    ownLines,
    ownFacts,
    /** What was asked for of the change so far, by the path after its own. */
    asked: (): string[] =>
      calls.filter(({ url }) => url !== FACTS_URL).map(({ url }) => url.slice(CHANGE_URL.length)),
    /** How many times the facts were asked for. */
    factsReadings: (): number => calls.filter(({ url }) => url === FACTS_URL).length,
    calls,
    /** Puts the page into the document. */
    open: async (): Promise<void> => {
      mounted = mount(Page, { target: document.body, props });
      await settle();
    },
    /** Goes to the window of lines that a link of the page leads to. */
    follow: async (href: string): Promise<void> => {
      const from = Number(new URL(href, 'http://localhost').searchParams.get('from'));
      props.data = { ...props.data, from };
      await settle();
    },
  };
}
