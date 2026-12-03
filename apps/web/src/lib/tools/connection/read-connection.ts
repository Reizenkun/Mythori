import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/launch-token.ts';
import type { ConnectionAnswer } from '../../types/connection.ts';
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
 * calls: each call asks the shell again.
 */
export async function readConnection(): Promise<ConnectionAnswer> {
  const address = await backendAddress();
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
