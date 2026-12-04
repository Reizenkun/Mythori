import { LAUNCH_TOKEN_HEADER } from '@mythori/shared/tools/launch-token.ts';
import { isPlainHttpOutside, isServiceAddress } from '@mythori/shared/tools/service-address.ts';
import type { DataAddress } from '../types/data-link.ts';

const MS_PER_SECOND = 1000;

// What a header value cannot hold. fetch refuses such a value before the request leaves, and its
// error quotes the whole value, or names a character of it.
const LINE_BREAKS_AND_NUL = ['\r', '\n', '\0'];
const MAX_HEADER_CHAR_CODE = 0xff;

/** A time limit as a message names it: "10 s". */
export function seconds(ms: number): string {
  return `${ms / MS_PER_SECOND} s`;
}

export function urlOf(address: DataAddress, path: string): string {
  return new URL(path, address.baseUrl).href;
}

function isHeaderValue(value: string): boolean {
  for (const char of value) {
    const isBeyondLatin1 = (char.codePointAt(0) ?? 0) > MAX_HEADER_CHAR_CODE;
    if (isBeyondLatin1 || LINE_BREAKS_AND_NUL.includes(char)) {
      return false;
    }
  }
  return true;
}

// Neither message names the address: it can carry a user name and a password.
function checkTokenAddress(baseUrl: string): void {
  // First: the plain-http check reads an empty address as the default one and lets it pass.
  if (!isServiceAddress(baseUrl)) {
    throw new Error("data's address must be http or https, with no user name or password");
  }
  if (isPlainHttpOutside(baseUrl)) {
    throw new Error(
      "data's address is plain http to another machine: the launch token goes there only over https",
    );
  }
}

/**
 * The header that carries the token, given only for an address the token may travel to: this
 * machine, or any machine over https. A token no header can carry is refused without being named.
 */
export function tokenHeader(address: DataAddress): Record<string, string> {
  checkTokenAddress(address.baseUrl);
  if (!isHeaderValue(address.token)) {
    throw new Error('the launch token is not a valid header value');
  }
  return { [LAUNCH_TOKEN_HEADER]: address.token };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// data answers a refusal with { error: { code } }. Any other body tells no more than the status.
function errorCodeOf(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.error)) {
    return null;
  }
  const { code } = body.error;
  return typeof code === 'string' ? code : null;
}

/**
 * The status of a refusal, with the code data gave for it: "401 auth.token_invalid", or "500".
 * A body cut short by the connection's abort rejects with the abort's reason, such as a time
 * limit; a body that broke on its own, or is not JSON, gives the status alone.
 */
export async function refusalText(response: Response, signal: AbortSignal): Promise<string> {
  const body: unknown = await response.json().catch(() => {
    signal.throwIfAborted();
    return null;
  });
  const code = errorCodeOf(body);
  if (code === null) {
    return String(response.status);
  }
  return `${response.status} ${code}`;
}

/**
 * Why a request failed, in the fewest words: the code of its cause, such as ECONNREFUSED, or else
 * the cause's message. fetch itself only says "fetch failed".
 */
export function causeText(error: unknown): string {
  const hasCause = error instanceof Error && error.cause !== undefined;
  const cause = hasCause ? error.cause : error;
  if (isRecord(cause) && typeof cause.code === 'string') {
    return cause.code;
  }
  if (cause instanceof Error) {
    return cause.message;
  }
  return String(cause);
}
