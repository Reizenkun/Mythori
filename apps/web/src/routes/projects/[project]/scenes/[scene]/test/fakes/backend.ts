import { narratorEdit } from '@mythori/shared/contract/facts-api.ts';
import {
  LINE_CHANGED,
  LINE_CLOSED,
  LINE_ORIGINAL_CHANGED,
  LINE_REFUSED,
  lineEdit,
  TRANSLATION_IN_PROGRESS,
} from '@mythori/shared/contract/projects-api.ts';
import type {
  FactEditAnswer,
  FactsAnswer,
  NarratorAnswer,
} from '@mythori/shared/types/project/facts-api.ts';
import type {
  LineEditAnswer,
  LineIssue,
  LineView,
  SceneJob,
  SceneTranslationAnswer,
  TranslateAnswer,
} from '@mythori/shared/types/project/projects-api.ts';
import type { RunSnapshot, RunStateAnswer } from '@mythori/shared/types/runs.ts';
import { fakeStream, stubFetch } from '../../../../../../../lib/test/fakes/fake-fetch.ts';
import type { ServerEvent } from '../../../../../../../lib/types/events.ts';
import { pass } from './clock.ts';
import { frameOf, PING } from './events.ts';
import { jobOf, workOf } from './scene-job.ts';
import { answerOf, linesUpTo, newSceneId, PROJECT_ID } from './scene-lines.ts';

const ORIGIN = 'http://127.0.0.1:4100';

type FetchCall = Parameters<Parameters<typeof stubFetch>[0]>[0];
type Route = (call: FetchCall) => Response | Promise<Response>;

export function refusal(httpStatus: number, code: string, details: object = {}): Response {
  return Response.json({ error: { code, ...details } }, { status: httpStatus });
}

// Writes a human's edit into the lines, or refuses it as the backend does.
function written(lines: LineView[], found: LineIssue[], call: FetchCall): Response {
  const edit = lineEdit.parse(JSON.parse(call.body ?? ''));
  const index = lines.findIndex(({ id }) => call.url.endsWith(`/lines/${id}/translation`));
  const line = lines[index];
  if (line === undefined) {
    return refusal(404, 'line.not_found');
  }
  if (line.isClosed) {
    return refusal(409, LINE_CLOSED);
  }
  if (line.sourceRevision !== edit.sourceRevision) {
    return refusal(409, LINE_ORIGINAL_CHANGED);
  }
  const seq = line.translation?.seq ?? null;
  if (seq !== edit.expectedSeq) {
    return refusal(409, LINE_CHANGED);
  }
  const checks = found.filter(({ code }) => !edit.keptAgainst?.includes(code));
  if (checks.length > 0) {
    return refusal(422, LINE_REFUSED, { checks });
  }
  const translation = { text: edit.text, seq: (seq ?? 0) + 1, lastChangedBy: 'human' } as const;
  lines[index] = { ...line, translation };
  const answer: LineEditAnswer = { translation };
  return Response.json(answer);
}

// What the backend holds beside the lines: the scene's job, the run of the work and who narrates.
interface Held {
  job: SceneJob | null;
  run: RunSnapshot;
  narrator: NarratorAnswer['narrator'];
}

// The two characters of the project.
function factsOf(): FactsAnswer {
  const characters = [1, 2].map((number) => ({
    id: characterId(number),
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
  return {
    project: {
      id: PROJECT_ID,
      name: 'First game',
      sourceLanguage: 'ja',
      targetLanguages: ['pt-BR'],
    },
    language: 'pt-BR',
    version: 1,
    characters,
    terms: [],
    addresses: [],
  };
}

/** The id of the character of this number: 1 and 2 have a card. */
export function characterId(number: number): string {
  return `019a4d6e-2f00-7000-b000-${String(number).padStart(12, '0')}`;
}

// Writes a human's word about the narrator, or refuses a character who has no card.
function narrated(held: Held, call: FetchCall): Response {
  const { person = null, characterId: tellerId = null } = narratorEdit.parse(
    JSON.parse(call.body ?? ''),
  ).set;
  const card = factsOf().characters.find(({ id }) => id === tellerId);
  if (tellerId !== null && card === undefined) {
    const issues = [{ path: 'set', message: 'The program does not keep this value.' }];
    return Response.json(
      { error: { code: 'request.invalid', on: 'body', issues } },
      { status: 422 },
    );
  }
  const character = card === undefined ? null : { id: card.id, sourceName: card.sourceName };
  const narrator = { person, character, humanFields: ['person', 'characterId'] };
  const isSame = JSON.stringify(narrator) === JSON.stringify(held.narrator);
  held.narrator = narrator;
  const answer: FactEditAnswer = { version: isSame ? null : 2, lines: 0 };
  return Response.json(answer);
}

// Puts the scene in the queue, or refuses it as the backend does.
function queued(held: Held): Response {
  if (held.job?.status === 'queued' || held.job?.status === 'running') {
    return refusal(409, TRANSLATION_IN_PROGRESS);
  }
  held.job = jobOf('queued');
  const answer: TranslateAnswer = { jobId: held.job.id, runState: 'running' };
  return Response.json(answer);
}

// Cancels the job that waits or runs, and leaves any other as it is.
function cancelled(held: Held): Response {
  if (held.job?.status === 'queued' || held.job?.status === 'running') {
    held.job = { ...held.job, status: 'cancelled' };
  }
  const answer: SceneTranslationAnswer = { job: held.job };
  return Response.json(answer);
}

function started(held: Held): Response {
  held.run = workOf('running');
  const answer: RunStateAnswer = { runId: 1, state: 'running' };
  return Response.json(answer);
}

/**
 * The backend behind the page, with one scene whose translation was never asked for and a run that
 * goes. It answers at once from `lines`, `held` and `found`, which a test may change, and a test may
 * put another answer in place of a route's own.
 */
export function backend(lineCount: number) {
  const sceneId = newSceneId();
  const scenePath = `${ORIGIN}/api/projects/${PROJECT_ID}/scenes/${sceneId}`;
  const factsPath = `${ORIGIN}/api/projects/${PROJECT_ID}/facts`;
  const lines: LineView[] = linesUpTo(lineCount);
  const streams: ReturnType<typeof fakeStream>[] = [];

  const ownLines: Route = ({ url }) => {
    const query = new URL(url).searchParams;
    const window = { from: Number(query.get('from')), to: Number(query.get('to')) };
    return Response.json(answerOf(sceneId, lines, window));
  };
  // What the checks find in whatever text is saved.
  const found: LineIssue[] = [];
  const ownSave: Route = (call) => written(lines, found, call);
  const held: Held = { job: null, run: workOf('running'), narrator: null };
  const ownTranslation: Route = () => {
    const answer: SceneTranslationAnswer = { job: held.job };
    return Response.json(answer);
  };
  const ownRun: Route = () => Response.json(held.run);
  const ownTranslate: Route = () => queued(held);
  const ownStartRun: Route = () => started(held);
  const ownCancel: Route = () => cancelled(held);
  const ownNarrator: Route = () => {
    const answer: NarratorAnswer = { narrator: held.narrator };
    return Response.json(answer);
  };
  const ownNarrate: Route = (call) => narrated(held, call);
  const ownFacts: Route = () => Response.json(factsOf());
  const routes = {
    lines: ownLines,
    save: ownSave,
    translation: ownTranslation,
    run: ownRun,
    translate: ownTranslate,
    startRun: ownStartRun,
    cancel: ownCancel,
    narrator: ownNarrator,
    narrate: ownNarrate,
    facts: ownFacts,
  };

  const calls = stubFetch((call) => {
    if (call.url === `${ORIGIN}/api/events`) {
      const stream = fakeStream(call);
      streams.push(stream);
      return stream.response;
    }
    if (call.method === 'GET' && call.url.startsWith(`${scenePath}/lines?`)) {
      return routes.lines(call);
    }
    if (
      call.method === 'PUT' &&
      call.url.startsWith(`${ORIGIN}/api/projects/${PROJECT_ID}/lines/`)
    ) {
      return routes.save(call);
    }
    switch (`${call.method} ${call.url}`) {
      case `GET ${scenePath}/translation`:
        return routes.translation(call);
      case `POST ${scenePath}/translation/cancel`:
        return routes.cancel(call);
      case `POST ${scenePath}/translation`:
        return routes.translate(call);
      case `GET ${ORIGIN}/api/run`:
        return routes.run(call);
      case `POST ${ORIGIN}/api/run/start`:
        return routes.startRun(call);
      case `GET ${factsPath}/narrators/${sceneId}`:
        return routes.narrator(call);
      case `PUT ${factsPath}/narrators/${sceneId}`:
        return routes.narrate(call);
      case `GET ${factsPath}`:
        return routes.facts(call);
    }
    throw new Error(`This backend has no route ${call.method} ${call.url}`);
  });

  return {
    sceneId,
    lines,
    held,
    found,
    routes,
    ownLines,
    ownSave,
    ownNarrator,
    ownNarrate,
    ownFacts,
    streams,
    calls,
    /** The calls to a path of the scene so far, by what follows its own path. */
    asked: (path: string): string[] =>
      calls
        .filter(({ url }) => url.startsWith(`${scenePath}/${path}`))
        .map(({ url }) => url.slice(scenePath.length + 1)),
    /** Makes the newest connection of the stream live. */
    connect: async (): Promise<void> => {
      streams.at(-1)?.send(PING);
      await pass(0);
    },
    send: async (event: ServerEvent): Promise<void> => {
      streams.at(-1)?.send(frameOf(event));
      await pass(0);
    },
  };
}
