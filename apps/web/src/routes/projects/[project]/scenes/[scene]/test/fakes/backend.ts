import {
  LINE_CHANGED,
  LINE_CLOSED,
  LINE_ORIGINAL_CHANGED,
  LINE_REFUSED,
  lineEdit,
  TRANSLATION_IN_PROGRESS,
} from '@mythori/shared/contract/projects-api.ts';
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

// What the backend holds beside the lines: the scene's job and the run of the work.
interface Held {
  job: SceneJob | null;
  run: RunSnapshot;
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
  const held: Held = { job: null, run: workOf('running') };
  const ownTranslation: Route = () => {
    const answer: SceneTranslationAnswer = { job: held.job };
    return Response.json(answer);
  };
  const ownRun: Route = () => Response.json(held.run);
  const ownTranslate: Route = () => queued(held);
  const ownStartRun: Route = () => started(held);
  const ownCancel: Route = () => cancelled(held);
  const routes = {
    lines: ownLines,
    save: ownSave,
    translation: ownTranslation,
    run: ownRun,
    translate: ownTranslate,
    startRun: ownStartRun,
    cancel: ownCancel,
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
