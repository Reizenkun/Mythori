// Sorts every way a model call can go wrong into one class with one reaction.
// Only `refusal` may move a scene to the restricted model: a malformed or
// schema-breaking answer is a formatting problem, not a content decision.

import type { Classified } from '../types/classify-error.ts';
import { namedPerMinute, refusalWaitMs } from './service-gate.ts';

/** Gemini's block reasons, as the API spells them: in lower case «safety» names a parameter as well (`safety_identifier`). */
const BLOCK_REASONS = /PROHIBITED_CONTENT|SAFETY|BLOCKLIST|SPII/;
/** Other services' words for a refusal. «Flagged» only of what was sent: an account flagged for review is the user's to settle. */
const POLICY_WORDS =
  /content[_ ]policy|content[_-]filter|blockReason|responsible ai|moderation|flagged_input|(?:prompt|input|request|content|message|text|output)s? (?:was|were|has been|have been|is|are) flagged/i;

const isPolicyText = (text: string) => BLOCK_REASONS.test(text) || POLICY_WORDS.test(text);

const CONTEXT_WORDS =
  /context[_ ]?(?:length|window|limit|size)|maximum context|too long|token limit/i;

/**
 * «maximum», then «tokens» further on the same line. Each line is looked at
 * once, from its first «maximum» on: one pattern for both words began again at
 * every «maximum» and read the rest of the line from each, and a body of
 * 40,000 of them took 4.7 seconds.
 */
function saysMaximumTokens(text: string): boolean {
  for (const [fromMaximum] of text.matchAll(/maximum.*/gi)) {
    if (/tokens/i.test(fromMaximum)) return true;
  }
  return false;
}

/** A request longer than the model takes. «Context» alone is no sign: it names a parameter (`context_management`) or a place («not supported in this context»). */
function isContextExceeded(text: string): boolean {
  return CONTEXT_WORDS.test(text) || saysMaximumTokens(text);
}

/** Classifies a finished response by its finish reason, before looking at the text. */
export function classifyFinish(
  finishReason: string | undefined,
  raw?: string | null,
): Classified | null {
  if (finishReason === 'content-filter')
    return { errorClass: 'refusal', detail: `finish: ${raw ?? finishReason}` };
  if (raw === 'refusal' || (raw && isPolicyText(raw)))
    return { errorClass: 'refusal', detail: `finish: ${raw}` };
  if (finishReason === 'length')
    return { errorClass: 'truncated', detail: 'output hit the token limit' };
  // A stream cut before the service said it was done: what came may read as a whole answer and not be one.
  if (finishReason === 'interrupted')
    return {
      errorClass: 'transient',
      detail: 'the stream was interrupted before the answer was done',
    };
  return null;
}

interface ApiErrorLike {
  statusCode?: number;
  responseBody?: string;
  responseHeaders?: Record<string, string>;
  message?: string;
  cause?: unknown;
  name?: string;
  code?: string;
  /** What a failed validation looked at. */
  value?: unknown;
  /** What a failed parse looked at. */
  text?: unknown;
  /** What the SDK read of an error answer, or of an error event inside a stream. */
  data?: unknown;
}

type ErrorChain = [ApiErrorLike, ...ApiErrorLike[]];

/** An error and what caused it: the SDK's own says «Invalid JSON response», its cause what came back. */
function chainOf(error: unknown): ErrorChain {
  const chain: ApiErrorLike[] = [];
  for (let e = error; e && typeof e === 'object' && chain.length < 5; e = (e as ApiErrorLike).cause)
    chain.push(e as ApiErrorLike);
  const [outer, ...causes] = chain;
  return outer === undefined ? [{}] : [outer, ...causes];
}

/** The most characters of a service's failure a result keeps. */
export const ERROR_BODY_MAX_CHARACTERS = 20_000;

/**
 * Where an error of the SDK holds what the service sent, the first that holds something read: the
 * body of an error answer, the text of an event that is no JSON, and an error event as the SDK read
 * it, with the shape its provider knows and with another.
 */
const ANSWER_FIELDS = ['responseBody', 'text', 'data', 'value'] as const;

/** What the service sent with a thrown failure, at most ERROR_BODY_MAX_CHARACTERS. Never throws. */
export function answerOf(error: unknown): string | undefined {
  try {
    for (const link of chainOf(error)) {
      for (const field of ANSWER_FIELDS) {
        const text = heldText(link, field);
        if (text !== undefined) return text.slice(0, ERROR_BODY_MAX_CHARACTERS);
      }
    }
  } catch {
    // A cause that cannot be read: nothing is known of what came.
  }
  return undefined;
}

/** The text a field of an error holds, a read event as its JSON; undefined when it holds none or cannot be read. */
function heldText(link: ApiErrorLike, field: (typeof ANSWER_FIELDS)[number]): string | undefined {
  try {
    const held: unknown = link[field];
    if (typeof held === 'string') return held === '' ? undefined : held;
    const isEvent =
      (field === 'data' || field === 'value') && typeof held === 'object' && held !== null;
    // An object may tell JSON to write nothing of it (`toJSON`).
    const json: string | undefined = isEvent ? JSON.stringify(held) : undefined;
    return json === '{}' || json === '[]' ? undefined : json;
  } catch {
    return undefined;
  }
}

/** The status inside a response that came with HTTP 200 and an `error` in place of the answer, as gateways pass on a provider's failure. */
function embeddedStatus(chain: ApiErrorLike[]): number | undefined {
  for (const e of chain) {
    const code = (e.value as { error?: { code?: unknown } } | null | undefined)?.error?.code;
    if (typeof code === 'number') return code;
  }
  return undefined;
}

/** Whether an error holds the answer it could not read. */
function holdsAnswer(link: ApiErrorLike): boolean {
  return link.value !== undefined || link.text !== undefined;
}

/**
 * The service's words: the body of an error answer and each error's message.
 * An error that could not read an answer holds it (`value`, `text`) and
 * repeats it in its message, as a body that came with HTTP 200 is the answer
 * too: the model's own words, which may say «safety» or «flagged» in a line of
 * the game. Of such an answer only the `error` a gateway put in its place is
 * the service's.
 */
function serviceWords(chain: ErrorChain): string {
  const outer = chain[0];
  const words = [outer.statusCode === 200 ? '' : (outer.responseBody ?? '')];
  for (const e of chain) {
    if (!holdsAnswer(e)) words.push(e.message ?? '');
    const embedded = (e.value as { error?: unknown } | null | undefined)?.error;
    if (embedded !== undefined) words.push(writtenJson(embedded));
  }
  return words.join(' ');
}

/** The value as JSON; empty when JSON cannot write it: nested too deep, a cycle, a BigInt. */
function writtenJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

/**
 * How a connection gives up waiting on a service that sends nothing. Bun's
 * fetch throws a TimeoutError after six minutes without a byte. Node's (undici)
 * gives these codes, through the SDK or bare: no headers, or no more of a
 * body begun, after 300 seconds (306 measured on Node 24.21 against a local
 * server that sent nothing). A connection that could not be made is no such
 * wait (UND_ERR_CONNECT_TIMEOUT): the service was not reached, and asking
 * again may reach it.
 */
const SILENCE_CODES: readonly string[] = ['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'];

function isSilence(error: ApiErrorLike): boolean {
  return error.name === 'TimeoutError' || SILENCE_CODES.includes(error.code ?? '');
}

/** The outer message, and the silent wait's own when the outer one does not already say it. */
function silenceDetail(outer: ApiErrorLike, silence: ApiErrorLike): string {
  const said = outer.message ?? '';
  const own = silence.message ?? '';
  const parts = said.includes(own) ? [said] : [said, own];
  const detail = parts.filter((part) => part !== '').join(': ');
  return (detail || 'the connection timed out').slice(0, 300);
}

/** The most characters of a thrown failure's own words a detail keeps. */
const SAID_MAX_CHARACTERS = 300;

/** What one error of a chain says of itself: its message, or its code when it has no message; '' when neither is text. */
function ownWords(link: ApiErrorLike): string {
  for (const field of ['message', 'code'] as const) {
    const said: unknown = link[field];
    const words = typeof said === 'string' ? said.trim() : '';
    if (words !== '') return words;
  }
  return '';
}

/**
 * The outer error's words, then each cause's own that is not said yet. The SDK says that an answer
 * failed, and only the runtime's errors under it say what became of the connection. The causes end
 * at the first error that holds the service's answer: a parse that failed, and what caused it,
 * quote that answer. A cause that names an address is left out: an address may carry a token. It
 * is looked for in the whole text, since what stands before it would hide the next cause.
 */
function saidWithCauses(chain: ErrorChain): string {
  const answerAt = chain.findIndex(holdsAnswer);
  const causes = answerAt === -1 ? chain.slice(1) : chain.slice(1, answerAt);
  let said = ownWords(chain[0]).slice(0, SAID_MAX_CHARACTERS);
  for (const cause of causes) {
    const whole = ownWords(cause);
    const words = whole.slice(0, SAID_MAX_CHARACTERS);
    const isLeftOut = words === '' || whole.includes('://') || said.includes(words);
    if (isLeftOut) continue;
    if (said === '') said = words;
    else if (said.endsWith(':')) said += ` ${words}`;
    else said += `: ${words}`;
  }
  return said.slice(0, SAID_MAX_CHARACTERS);
}

const REDIRECT_STATUSES: readonly number[] = [301, 302, 303, 307, 308];

/** An answer that fetch follows to another address, unless told not to; 300 and 304 it gives back as they are. */
export function isRedirectStatus(status: number): boolean {
  return REDIRECT_STATUSES.includes(status);
}

/**
 * A redirect comes back when it was not followed: the request carried a key (key-guard.ts), or
 * the answer named no address to go to. It is told by its status before any words of its page,
 * as the check of a service tells it. Asked again, it would come back again.
 */
function notFollowed(status: number): Classified {
  return {
    errorClass: 'fatal_config',
    detail: `HTTP ${status}: the service answered with a redirect, which was not followed`,
  };
}

/** Classifies a thrown error (HTTP failures, network problems). */
export function classifyThrown(error: unknown): Classified {
  const chain = chainOf(error);
  const outer = chain[0];
  // A failure that came with HTTP 200 has its status inside, if any: 200 itself says nothing.
  const status = embeddedStatus(chain) ?? (outer.statusCode === 200 ? undefined : outer.statusCode);
  const body = serviceWords(chain);
  if (status !== undefined && isRedirectStatus(status)) return notFollowed(status);
  const isRefusalStatus = !status || status === 400 || status === 403 || status === 451;
  if (isPolicyText(body) && isRefusalStatus)
    return { errorClass: 'refusal', detail: body.slice(0, 300) };
  // Money, not load: retrying cannot help, the user has to act. OpenAI reports
  // an exhausted quota as 429, so the body decides before the status. A 429
  // that only points to the billing page is a limit: OpenAI's and Gemini's free
  // tiers say a payment method there raises it.
  const saysNoMoney =
    /insufficient[_ ](?:quota|balance|funds|credits?)|payment required|out of credits/i.test(body);
  const pointsToBilling = status !== 429 && /billing/i.test(body);
  const isBilling = status === 402 || saysNoMoney || pointsToBilling;
  if (isBilling)
    return {
      errorClass: 'fatal_config',
      detail: `billing: ${(outer.message ?? `HTTP ${status}`).slice(0, 200)}`,
    };
  if (status === 429) {
    const said = (outer.responseBody ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    return {
      errorClass: 'rate_limit',
      detail: said ? `HTTP 429: ${said}` : 'HTTP 429',
      retryAfterMs: refusalWaitMs(outer.responseHeaders, body),
      perMinute: namedPerMinute(body),
    };
  }
  if (status === 401 || status === 403)
    return { errorClass: 'fatal_config', detail: `HTTP ${status}: the key was rejected` };
  if (status === 404)
    return { errorClass: 'fatal_config', detail: 'HTTP 404: the model or endpoint does not exist' };
  if (status === 400 && isContextExceeded(body)) {
    return { errorClass: 'truncated', detail: 'request exceeds the model context' };
  }
  if (status && status >= 500) return { errorClass: 'transient', detail: `HTTP ${status}` };
  // The connection gave up waiting on a silent service: asking again would wait
  // as long, so it is a timeout like the call's own.
  const silence = chain.find(isSilence);
  if (!status && silence !== undefined)
    return { errorClass: 'timeout', detail: silenceDetail(outer, silence) };
  if (
    !status &&
    /timeout|ECONNRESET|ETIMEDOUT|socket|network|fetch failed|aborted|terminated/i.test(
      `${outer.name} ${outer.code} ${body}`,
    )
  ) {
    return { errorClass: 'transient', detail: saidWithCauses(chain) || 'network error' };
  }
  if (status === 400) return { errorClass: 'fatal_config', detail: body.slice(0, 300) };
  if (status === 413)
    return { errorClass: 'truncated', detail: 'HTTP 413: the request is too large' };
  // Asked again the same way, a request turned down as it stands is turned down again; 408 and 409 are the 4xx the AI SDK itself retries.
  const isRequestRefused =
    status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 409;
  if (isRequestRefused)
    return { errorClass: 'fatal_config', detail: `HTTP ${status}: ${body.slice(0, 280)}` };
  return { errorClass: 'transient', detail: saidWithCauses(chain) || String(error).slice(0, 300) };
}

/**
 * The request option the service turned down: the processing tier (Flex,
 * Priority: the model does not offer it, or it has no room right now) or the
 * reasoning effort the model does not take, Claude's thinking and effort and
 * Gemini's thinkingConfig included. Only meaningful for a call that set that
 * option.
 */
export function optionRefused(error: unknown): 'tier' | 'reasoning' | null {
  const e = (error ?? {}) as ApiErrorLike;
  const status = e.statusCode;
  const body = `${e.responseBody ?? ''} ${e.message ?? ''}`;
  if (status === 429)
    return /flex|service[_ ]tier|resource unavailable/i.test(body) ? 'tier' : null;
  // A key, an account or a model turned down (401, 403, 404) is turned down
  // without the option too, and a request too long may count its reasoning tokens.
  const isRequestRefused = status === 400 || status === 422;
  if (!isRequestRefused || isContextExceeded(body)) return null;
  if (/service[_ ]tier|flex/i.test(body)) return 'tier';
  return /reasoning|thinking|effort/i.test(body) ? 'reasoning' : null;
}

/** A code fence, of three backticks or of three tildes. */
const FENCES: readonly string[] = ['```', '~~~'];

/**
 * The answer inside the code fence a model may put around it, «json» after
 * the opening one or not. Taken off by plain string operations: the pattern
 * that did it began again at every space of a run, and an answer followed by
 * 120,000 spaces and a letter took 6 seconds.
 */
function unfenced(text: string): string {
  let answer = text.trim();
  const opening = FENCES.find((fence) => answer.startsWith(fence));
  if (opening !== undefined) {
    answer = answer.slice(opening.length);
    if (answer.startsWith('json')) answer = answer.slice('json'.length);
    answer = answer.trimStart();
  }
  const closing = FENCES.find((fence) => answer.endsWith(fence));
  if (closing !== undefined) {
    answer = answer.slice(0, -closing.length);
    answer = answer.trimEnd();
  }
  return answer;
}

/** Parses model text that should be JSON and tells invalid JSON from a schema mismatch. */
export function parseStructured<T>(
  text: string,
  schema: {
    safeParse(
      v: unknown,
    ):
      | { success: true; data: T }
      | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
): { ok: true; data: T } | { ok: false; classified: Classified } {
  const json = unfenced(text);
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { ok: false, classified: { errorClass: 'invalid_json', detail: json.slice(0, 200) } };
  }
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, data: parsed.data };
  const detail = parsed.error.issues
    .slice(0, 10)
    .map((i) => `${i.path.map(String).join('.')}: ${i.message}`)
    .join('; ');
  return { ok: false, classified: { errorClass: 'schema_violation', detail } };
}
