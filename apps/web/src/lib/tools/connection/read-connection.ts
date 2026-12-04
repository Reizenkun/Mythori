import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import type { ConnectionAnswer } from '../../types/connection.ts';
import type { BackendAddress, ShellAnswer } from '../../types/shell.ts';
import { backendAddress } from '../shell/index.ts';

// The backend answers the window without Access-Control-Allow-Credentials: the token header is
// its whole authorization, so the request carries no cookie.
const DESKTOP_CREDENTIALS = 'omit';
// Served by the server, the page asks its own origin, where the session's cookie goes along.
const BROWSER_BASE_URL = '';
const BROWSER_CREDENTIALS = 'same-origin';

/**
 * Where the backend is and how to authorize to it. Inside the desktop program: the backend on
 * this machine with the launch token; in a browser: the page's own origin. Not kept between
 * calls: each call asks the shell again. A signal that aborts, before or during the shell's
 * wait, gives stopped at once.
 */
export async function readConnection(signal?: AbortSignal): Promise<ConnectionAnswer> {
  if (signal?.aborted) {
    return { status: 'stopped' };
  }
  const address = await untilStopped(backendAddress(), signal);
  if (address === null) {
    return { status: 'stopped' };
  }
  if (address.status === 'failed') {
    return address;
  }
  if (address.status === 'needs_program') {
    return {
      status: 'ready',
      connection: { baseUrl: BROWSER_BASE_URL, headers: {}, credentials: BROWSER_CREDENTIALS },
    };
  }
  const { port, token } = address.value;
  return {
    status: 'ready',
    connection: {
      baseUrl: `http://127.0.0.1:${port}`,
      headers: { [LAUNCH_TOKEN_HEADER]: token },
      credentials: DESKTOP_CREDENTIALS,
    },
  };
}

// The shell's answer, or null as soon as the signal aborts. The shell's call then ends by its own
// limit, never rejecting, and its answer is dropped.
function untilStopped(
  answer: Promise<ShellAnswer<BackendAddress>>,
  signal: AbortSignal | undefined,
): Promise<ShellAnswer<BackendAddress> | null> {
  if (signal === undefined) {
    return answer;
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      resolve(null);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    answer.then((value) => {
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    });
  });
}
