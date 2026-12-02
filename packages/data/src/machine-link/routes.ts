import { MACHINE_EVENTS_PATH, MACHINE_PING_EVENT } from '@mythori/shared/contract/machine-link.ts';
import { Elysia, sse } from 'elysia';
import { pingFrames } from './tools/stream.ts';

export function machineLinkRoutes() {
  return new Elysia().get(MACHINE_EVENTS_PATH, async function* ({ request }) {
    // The stream ends on the request's own abort: a cancelled body alone would keep the timer
    // until the next ping.
    for await (const at of pingFrames(request.signal)) {
      yield sse({ event: MACHINE_PING_EVENT, data: at });
    }
  });
}
