import { timingSafeEqual } from 'node:crypto';
import { LOOPBACK_HOST } from '../system/listen.ts';
import type { GuardVerdict, LocalAddress, RequestFacts } from '../types/launch.ts';

/**
 * Decides whether the backend answers a request. The Host check turns away a page that reached
 * the port through a name of its own; the Origin check, a page of another site; the token, any
 * program the shell did not give it to. A preflight carries no token, so it is judged by its
 * Origin alone.
 */
export function judgeRequest(facts: RequestFacts, local: LocalAddress): GuardVerdict {
  const isLocalHost = facts.host === `${LOOPBACK_HOST}:${local.port}`;
  if (!isLocalHost) {
    return { kind: 'refuse', status: 403, code: 'auth.host_forbidden' };
  }
  const isForeignOrigin = facts.origin !== null && facts.origin !== local.windowOrigin;
  if (isForeignOrigin) {
    return { kind: 'refuse', status: 403, code: 'auth.origin_forbidden' };
  }
  const isPreflight =
    facts.method === 'OPTIONS' && facts.origin !== null && facts.requestedMethod !== null;
  if (isPreflight) {
    return { kind: 'preflight' };
  }
  const hasToken = facts.token !== null && isSameToken(facts.token, local.token);
  if (!hasToken) {
    return { kind: 'refuse', status: 401, code: 'auth.token_invalid' };
  }
  return { kind: 'pass' };
}

// timingSafeEqual throws on buffers of different lengths, so the lengths are compared first;
// the length of the token is no secret.
function isSameToken(given: string, expected: string): boolean {
  const givenBytes = Buffer.from(given);
  const expectedBytes = Buffer.from(expected);
  if (givenBytes.length !== expectedBytes.length) {
    return false;
  }
  return timingSafeEqual(givenBytes, expectedBytes);
}
