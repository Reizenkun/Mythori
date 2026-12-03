import {
  MACHINE_CONTRACT,
  MACHINE_EVENTS_PATH,
  MACHINE_HELLO_PATH,
  MACHINE_PING_EVENT,
  machineHello,
} from '@mythori/shared/contract/machine-link.ts';
import { Elysia, sse } from 'elysia';
import { judgeHello } from './tools/hello.ts';
import { pingFrames } from './tools/stream.ts';

export function machineLinkRoutes() {
  return (
    // The app around these routes answers a rejected request: alone, Elysia's answer would
    // repeat what was sent.
    new Elysia()
      .get(MACHINE_EVENTS_PATH, async function* ({ request }) {
        // The stream ends on the request's own abort: a cancelled body alone would keep the
        // timer until the next ping.
        for await (const at of pingFrames(request.signal)) {
          yield sse({ event: MACHINE_PING_EVENT, data: at });
        }
      })
      // A machine of another contract is an answer, not an error: it learns which side is behind.
      .post(MACHINE_HELLO_PATH, ({ body }) => judgeHello(body, MACHINE_CONTRACT), {
        body: machineHello,
      })
  );
}
