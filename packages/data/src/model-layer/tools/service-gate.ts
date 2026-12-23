import type { RateHeaders } from '../types/service-gate.ts';

// How fast one model of a service may be asked, shared by every call the app makes to it
// (translation, checks, analysis, scene names; every run and project).
// Requests to one model of a service leave a little apart, so ten jobs handed out at once
// do not reach it in the same instant. A service that answers 429 holds all of
// them for the pause it asks, not only the call it refused, and is asked more
// slowly from then on: at the rate its answer names ("limited to 60 per
// minute"), else, or when it refuses again at that rate, with twice the gap
// between requests at each burst it refuses, which narrows again while it
// refuses none. Ten jobs would otherwise each wait on
// their own, ask again together and be refused again.
//
// Every answer may say more, refused or not, in the headers any service may
// send (rateHeaders): a count of requests left and when it fills again, so the
// requests spread over what is left and wait while none is, before a refusal.
// The app knows no service by name: it reads what each one says.

const MINUTE = 60_000;
/** The gap between two requests to one model of a service while it has refused none: no burst at a run's start. */
const LEAST_GAP_MS = 200;
/** The gap after the first refusal that names no rate; it doubles with each, up to the widest. */
const FIRST_GAP_MS = 500;
const WIDEST_GAP_MS = 5_000;
/** After this long without a refusal the gap halves again, back down to the least. */
const NARROW_AFTER_MS = 2 * MINUTE;
/** The pause after a refusal that says none (no Retry-After). */
const PAUSE_MS = 2_000;
/** Of the rate a service names, what is used: its minute and ours do not start together. */
const NAMED_SHARE = 0.9;
/**
 * The longest wait an answer can impose. A longer one is a quota of the day or
 * a reset misread (a Unix time taken for seconds): the request goes again
 * then, and is refused again if the quota is truly spent.
 */
const LONGEST_WAIT_MS = 15 * MINUTE;

/**
 * Every moment a gate keeps is a reading of `performance.now()`, which no correction of the machine's
 * time sets back or forward. Such a moment means nothing outside this process.
 */
class ServiceGate {
  /** When the requests of the last minute were sent. */
  private readonly sent: number[] = [];
  /** The part of the rate the service named in a refusal that the app keeps to. */
  private perMinute: number | null = null;
  private gap = LEAST_GAP_MS;
  /** The gap the service's own count allows, as its last answer gave it: the time to its reset over the requests left. */
  private counted = 0;
  private changedAt = 0;
  /** No request before this. */
  private until = 0;
  /** Aborted when an answer narrows the gap: the requests asleep on the wider one look again. */
  private wake = new AbortController();

  /** Waits until a request may go, and counts it. Returns at once when `signal` is aborted. */
  async pass(signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) return;
      const now = performance.now();
      this.forget(now);
      const last = this.sent.at(-1);
      const spacing = Math.max(this.gap, this.counted);
      let ready = Math.max(this.until, last === undefined ? 0 : last + spacing);
      const oldestCounted =
        this.perMinute === null ? undefined : this.sent[this.sent.length - this.perMinute];
      if (oldestCounted !== undefined) ready = Math.max(ready, oldestCounted + MINUTE);
      if (ready <= now) {
        this.sent.push(now);
        return;
      }
      const woken =
        signal === undefined ? this.wake.signal : AbortSignal.any([signal, this.wake.signal]);
      await sleep(ready - now, woken);
    }
  }

  /** The service refused with 429: everyone waits, and it is asked more slowly. */
  refused(retryAfterMs: number | undefined, namedPerMinute: number | undefined) {
    const now = performance.now();
    // No request leaves during a pause: a refusal within one is of a request
    // sent before it, refused for the same burst. Each refusal doubling the gap
    // took ten jobs refused together to 12 a minute.
    const isSameBurst = now < this.until;
    const wasKeptToNamedRate = this.perMinute !== null;
    this.until = Math.max(this.until, now + (retryAfterMs ?? PAUSE_MS));
    this.changedAt = now;
    if (namedPerMinute) this.perMinute = Math.max(1, Math.floor(namedPerMinute * NAMED_SHARE));
    if (isSameBurst) return;
    // The first rate a service names is kept to as it is: a wider gap would hold a fast one below it.
    if (namedPerMinute && !wasKeptToNamedRate) return;
    // Too many at once, too many a minute without a number, or refused while
    // kept to the rate named, whose limit is tighter (one model's under the
    // account's): either way, further apart.
    this.gap = Math.min(WIDEST_GAP_MS, Math.max(FIRST_GAP_MS, this.gap * 2));
  }

  /** An answer's headers: everyone waits while its count is spent, and the requests spread over what is left. */
  heard(rate: RateHeaders) {
    if (rate.waitMs !== undefined)
      this.until = Math.max(this.until, performance.now() + rate.waitMs);
    // The gap is the last answer's: one that says no count, or a spent one, leaves none.
    const counted = rate.gapMs ?? 0;
    const isNarrower = counted < this.counted;
    this.counted = counted;
    // Answers come back out of order: a request asleep on a wider gap would
    // sleep it out while the requests after it went on this one.
    if (isNarrower) {
      this.wake.abort();
      this.wake = new AbortController();
    }
  }

  private forget(now: number) {
    const isOld = (sentAt: number | undefined) => sentAt !== undefined && sentAt <= now - MINUTE;
    while (isOld(this.sent[0])) this.sent.shift();
    if (this.gap > LEAST_GAP_MS && now - this.changedAt > NARROW_AFTER_MS) {
      this.gap = Math.max(LEAST_GAP_MS, this.gap / 2);
      this.changedAt = now;
    }
  }
}

/** Waits `ms`, or until `signal` aborts: a stopped run waits out no pause. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** One gate per service and model: a refusal of one model slows no other. */
const gates = new Map<string, ServiceGate>();
const modelGates = new WeakMap<object, ServiceGate>();

/** Ties a model to the gate of `modelId` on the service `serviceId` (provider-factory.ts); a model never tied, as in tests, goes ungated. */
export function gateModel(model: object, serviceId: string, modelId: string) {
  // A list, not the two ids joined by a separator that an id may hold:
  // «a» with «b|c» and «a|b» with «c» are two gates.
  const key = JSON.stringify([serviceId, modelId]);
  let gate = gates.get(key);
  if (!gate) {
    gate = new ServiceGate();
    gates.set(key, gate);
  }
  modelGates.set(model, gate);
}

export function gateOf(model: unknown): ServiceGate | null {
  return model && typeof model === 'object' ? (modelGates.get(model) ?? null) : null;
}

/** The keys of the gates made so far: for tests. */
export function gateKeys(): string[] {
  return [...gates.keys()];
}

/** Forgets every gate: for tests. */
export function resetGates() {
  gates.clear();
}

/** The words after a rate («per minute», «requests/min»), right after the digit its number ends in. */
const MINUTE_WORDS = /(?<=\d)\s*(?:requests?\s*)?(?:per|\/|a|each)\s*min(?:ute)?\b/i;
/** The number a text ends in, with thousands separators and a fraction or without. */
const NUMBER_AT_END = /$(?<=(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?))/;

function digitsBeforeMinuteWords(text: string): string | undefined {
  const words = MINUTE_WORDS.exec(text);
  if (words === null) return undefined;
  return NUMBER_AT_END.exec(text.slice(0, words.index))?.[1];
}

/** OpenAI's form: "requests per min (RPM): Limit 60". */
function digitsOfRequestLimit(text: string): string | undefined {
  for (const heading of text.matchAll(/requests per min[^:]*/gi)) {
    const limit = /:\s*limit\s*(\d{1,3}(?:,\d{3})+|\d+)/iy;
    limit.lastIndex = heading.index + heading[0].length;
    const digits = limit.exec(text)?.[1];
    if (digits !== undefined) return digits;
  }
  return undefined;
}

/**
 * The rate a refusal names, per minute: "limited to 60 per minute",
 * "60 requests/min", "1,200 per minute", OpenAI's "on requests per min (RPM):
 * Limit 60". A number may have thousands separators and a fraction.
 *
 * Read from the words back to the number: a pattern that began at the number
 * began again at every digit of a run and read the rest of it, and 60,000
 * digits took 3.7 seconds.
 */
export function namedPerMinute(text: string): number | undefined {
  const digits = digitsBeforeMinuteWords(text) ?? digitsOfRequestLimit(text);
  const n = digits === undefined ? NaN : Number(digits.replaceAll(',', ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * A count of requests left and the header that says when it fills again, in
 * each family a service may send: OpenAI's, which compatible services copy
 * (reset as "1s" or "6m0s"); Anthropic's (reset as an RFC 3339 time); the
 * generic X-RateLimit and the IETF draft's RateLimit (reset in seconds, or as a
 * Unix time). Header names come lowercased.
 */
const REQUEST_COUNTS: [remaining: string, reset: string][] = [
  ['x-ratelimit-remaining-requests', 'x-ratelimit-reset-requests'],
  ['anthropic-ratelimit-requests-remaining', 'anthropic-ratelimit-requests-reset'],
  ['x-ratelimit-remaining', 'x-ratelimit-reset'],
  ['ratelimit-remaining', 'ratelimit-reset'],
];
const DURATION = /^(?:\d+(?:\.\d+)?(?:ms|h|m|s))+$/;
const DURATION_PART = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: MINUTE, h: 60 * MINUTE };
/** A reset past these is a point in time, not a span: seconds since 1970 (2001 on), then milliseconds. */
const UNIX_SECONDS = 1e9;
const UNIX_MS = 1e12;

/** A wait that means one: more than nothing, at most the longest. */
const waitOf = (ms: number): number | undefined =>
  ms > 0 ? Math.min(ms, LONGEST_WAIT_MS) : undefined;

function numberOf(value: string | undefined): number | undefined {
  if (value === undefined || !value.trim()) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** "6m0s", "1.5s", "20ms", "1h2m3s" in milliseconds. */
function durationMs(value: string): number {
  let ms = 0;
  for (const [, amount, unit] of value.matchAll(DURATION_PART)) {
    const unitMs = UNIT_MS[unit ?? ''];
    if (unitMs !== undefined) ms += Number(amount) * unitMs;
  }
  return ms;
}

/** How long until a reset, in any of the forms the families write it. */
function resetMs(value: string | undefined, now: number): number | undefined {
  if (value === undefined || !value.trim()) return undefined;
  const n = numberOf(value);
  if (n !== undefined && n > UNIX_MS) return waitOf(n - now);
  if (n !== undefined && n > UNIX_SECONDS) return waitOf(n * 1000 - now);
  if (n !== undefined) return waitOf(n * 1000);
  if (DURATION.test(value.trim())) return waitOf(durationMs(value.trim()));
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : waitOf(at - now);
}

/** Retry-After as seconds or as an HTTP date, and the retry-after-ms some services send beside it. */
function retryAfterMs(headers: Record<string, string>, now: number): number | undefined {
  const ms = numberOf(headers['retry-after-ms']);
  if (ms !== undefined) return waitOf(ms);
  const after = headers['retry-after'];
  if (after === undefined) return undefined;
  const seconds = numberOf(after);
  if (seconds !== undefined) return waitOf(seconds * 1000);
  const at = Date.parse(after);
  return Number.isNaN(at) ? undefined : waitOf(at - now);
}

/**
 * What an answer's headers say of its service's limit: how long every request
 * waits (Retry-After, or the reset of a count that is spent) and the least gap
 * the counts allow (the time to a reset over the requests left).
 *
 * `now` is the wall clock: a header may name a moment by the service's clock. It is made a span
 * here, and the gate gets only spans.
 */
export function rateHeaders(
  headers: Record<string, string> | undefined,
  now = Date.now(),
): RateHeaders {
  if (!headers) return {};
  const rate: RateHeaders = {};
  const asked = retryAfterMs(headers, now);
  if (asked !== undefined) rate.waitMs = asked;
  for (const [remainingName, resetName] of REQUEST_COUNTS) {
    const remaining = numberOf(headers[remainingName]);
    const reset = resetMs(headers[resetName], now);
    if (remaining === undefined || reset === undefined) continue;
    if (remaining <= 0) rate.waitMs = Math.max(rate.waitMs ?? 0, reset);
    else rate.gapMs = Math.max(rate.gapMs ?? 0, reset / remaining);
  }
  return rate;
}

/** How long a refusal asks to wait: its headers, else Google's RetryInfo in its body (`"retryDelay": "51s"`). */
export function refusalWaitMs(
  headers: Record<string, string> | undefined,
  body: string,
  now = Date.now(),
): number | undefined {
  const fromHeaders = rateHeaders(headers, now).waitMs;
  if (fromHeaders !== undefined) return fromHeaders;
  const delay = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  return delay ? waitOf(Number(delay[1]) * 1000) : undefined;
}
