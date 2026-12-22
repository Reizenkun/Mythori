import { helloAnswer, MACHINE_HELLO_PATH } from '@mythori/shared/contract/machine-link.ts';
import type { HelloAnswer, MachineHello } from '@mythori/shared/types/machine-link.ts';
import { causeText, refusalText, seconds, tokenHeader, urlOf } from '../tools/request.ts';
import type { DataAddress } from '../types/data-link.ts';

export const HELLO_DEADLINE_MS = 10_000;

const JSON_TYPE = 'application/json';
const UNREADABLE = "data's answer to hello is unreadable";

async function postHello(
  address: DataAddress,
  hello: MachineHello,
  signal: AbortSignal,
): Promise<Response> {
  // Before the try: a token that cannot be sent is its own fault, not an unreachable data.
  const headers = { ...tokenHeader(address), 'content-type': JSON_TYPE };
  try {
    return await fetch(urlOf(address, MACHINE_HELLO_PATH), {
      method: 'POST',
      headers,
      body: JSON.stringify(hello),
      // A followed redirect would take the token along: fetch drops only its own credentials.
      redirect: 'error',
      signal,
    });
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(`data cannot be reached: ${causeText(error)}`, { cause: error });
  }
}

// Text that is not JSON reads as no answer at all, which the schema then refuses.
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function readAnswer(response: Response, signal: AbortSignal): Promise<HelloAnswer> {
  const text = await response.text().catch((error: unknown) => {
    signal.throwIfAborted();
    throw new Error(`data's answer to hello broke: ${causeText(error)}`, { cause: error });
  });
  const answer = helloAnswer.safeParse(parseJson(text));
  if (!answer.success) {
    throw new Error(UNREADABLE);
  }
  return answer.data;
}

/**
 * Introduces the machine to data and gives data's answer. A machine data cannot work with gets
 * that answer back; only an exchange that failed throws, and no message holds the token. A stop
 * through the caller's signal throws that signal's own reason.
 */
export async function sayHello(
  address: DataAddress,
  hello: MachineHello,
  signal?: AbortSignal,
): Promise<HelloAnswer> {
  signal?.throwIfAborted();
  const connection = new AbortController();
  // The stop is passed on by hand, not joined with AbortSignal.any: a joined signal nobody
  // listens to takes the reason of whichever abort came last, not first.
  const onStop = (): void => {
    connection.abort(signal?.reason);
  };
  signal?.addEventListener('abort', onStop, { once: true });
  // One limit for the request and the answer's body: data that sends headers and then stalls is
  // as silent as data that sends nothing.
  const timer = setTimeout(() => {
    connection.abort(new Error(`data did not answer hello in ${seconds(HELLO_DEADLINE_MS)}`));
  }, HELLO_DEADLINE_MS);
  try {
    const response = await postHello(address, hello, connection.signal);
    if (!response.ok) {
      throw new Error(`data refused hello: ${await refusalText(response, connection.signal)}`);
    }
    return await readAnswer(response, connection.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onStop);
  }
}
