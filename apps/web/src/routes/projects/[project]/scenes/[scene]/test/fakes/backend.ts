import type { LineView } from '@mythori/shared/types/project/projects-api.ts';
import { fakeStream, stubFetch } from '../../../../../../../lib/test/fakes/fake-fetch.ts';
import type { ServerEvent } from '../../../../../../../lib/types/events.ts';
import { pass } from './clock.ts';
import { frameOf, PING } from './events.ts';
import { answerOf, linesUpTo, newSceneId, PROJECT_ID } from './scene-lines.ts';

const ORIGIN = 'http://127.0.0.1:4100';

type FetchCall = Parameters<Parameters<typeof stubFetch>[0]>[0];
type Route = (call: FetchCall) => Response | Promise<Response>;

export function refusal(httpStatus: number, code: string): Response {
  return Response.json({ error: { code } }, { status: httpStatus });
}

/**
 * The backend behind the page, with one scene. It answers at once from `lines`, which a test may
 * change, and a test may put another answer in place of a route's own.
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
  const routes = { lines: ownLines };

  const calls = stubFetch((call) => {
    if (call.url === `${ORIGIN}/api/events`) {
      const stream = fakeStream(call);
      streams.push(stream);
      return stream.response;
    }
    if (call.method === 'GET' && call.url.startsWith(`${scenePath}/lines?`)) {
      return routes.lines(call);
    }
    throw new Error(`This backend has no route ${call.method} ${call.url}`);
  });

  return {
    sceneId,
    lines,
    routes,
    ownLines,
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
