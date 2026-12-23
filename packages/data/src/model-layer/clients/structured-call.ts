import type { LanguageModel, StreamTextTransform, TextStreamPart, ToolSet } from 'ai';
import { Output, streamText } from 'ai';
import type { z } from 'zod';
import {
  answerOf,
  classifyFinish,
  classifyThrown,
  optionRefused,
  parseStructured,
} from '../tools/classify-error.ts';
import { withoutKeyOf } from '../tools/key-free.ts';
import { shapeInstruction } from '../tools/schema-text.ts';
import { gateOf, rateHeaders } from '../tools/service-gate.ts';
import type { ProviderOptions } from '../types/provider-factory.ts';
import type {
  CallSystem,
  CallUsage,
  RequestOption,
  StructuredCallOptions,
  StructuredCallResult,
} from '../types/structured-call.ts';
import { thinkingRoom, withoutOption } from './provider-factory.ts';

type Gate = NonNullable<ReturnType<typeof gateOf>>;

/** Used when a step does not set its own, as translation does not. */
export const DEFAULT_TEMPERATURE = 0.3;

/** The room for an answer when a step does not set its own. */
export const DEFAULT_OUTPUT_TOKENS = 8000;

/**
 * How long a call waits for its answer. The answer comes whole, so a slow
 * model cannot be told from a service that holds the request and never
 * answers: the limit leaves a slow model room to write all it may (75 ms a
 * token), and never less than five minutes. Node's fetch gives up on a request
 * that brings no byte for five minutes, before the answer starts or between two
 * pieces of it, and that failure comes back as a timeout too, as this limit's
 * does, in the connection's words. Work for a model is cut to fit, as the parts
 * of a long scene's analysis are.
 */
export function callTimeLimit(maxOutputTokens: number): number {
  return Math.max(5 * 60_000, maxOutputTokens * 75);
}

/**
 * The system prompt as a call sends it, marked as the end of what a service
 * may keep in its prompt cache: every request of a step in a run starts with
 * the same one. Anthropic's API caches nothing a request does not mark; the
 * mark is the AI SDK's option for that kind of service, and no other kind is
 * sent it (their caches, where they have one, work unasked).
 *
 * Measured 2026-11-16 on real translator requests of five lines, three in a
 * row, the third of another scene. claude-haiku-5-5 and claude-sonnet-5-5:
 * unmarked 0 of 2,619 input tokens read from the cache every time, marked
 * 1,776 written once and 1,776 read by each later request (68%; the price of
 * a read is a tenth of fresh input or less). Two models of an
 * OpenAI-compatible service read 1,560 of 1,561 and 1,472 of 1,513 on the
 * same request again and 768 and 808 on the other scene's, with the mark and
 * without. The marked start of an analysis request is 4,448 tokens and of a
 * check's 2,041 (the frozen evals on claude-haiku-5-5, each later request
 * read them). The translation of a game of 36,518 lines on Claude models
 * had read 0 of 10.3M input tokens; its 351 analysis calls would have read
 * half their input.
 */
export function cachedSystem(system: string): CallSystem {
  return {
    role: 'system',
    content: system,
    providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
  };
}

/** The detail of a call its caller stopped. */
export const STOPPED_DETAIL = 'stopped by its caller';

/** Refusals over the rate a call waits out at the gate of its service and model before it gives the 429 to its caller. */
const RATE_REFUSALS = 8;

/** The order a result names the options in. */
const REQUEST_OPTIONS: readonly RequestOption[] = ['tier', 'reasoning'];

/**
 * The options a model turned down as it stands (it does not take Flex or that
 * reasoning effort), left out of its later calls: asked with them every time,
 * each chunk of a run cost two requests, the first refused. A run's chunks
 * share one model; the settings' next change makes a new one.
 */
const turnedDown = new WeakMap<object, Set<RequestOption>>();

function turnedDownBy(model: unknown): ReadonlySet<RequestOption> | undefined {
  return model && typeof model === 'object' ? turnedDown.get(model) : undefined;
}

/** The options a request of the model is sent, and which of those given it goes without. */
function withoutTurnedDown(
  model: unknown,
  options: ProviderOptions | undefined,
): { kept: ProviderOptions | undefined; leftOut: RequestOption[] } {
  let kept = options;
  const leftOut: RequestOption[] = [];
  for (const option of turnedDownBy(model) ?? []) {
    const plainer = withoutOption(kept, option);
    if (plainer !== kept) leftOut.push(option);
    kept = plainer;
  }
  return { kept, leftOut };
}

/** The result with these options named among those its request went without. */
function withLeftOut<T>(
  result: StructuredCallResult<T>,
  options: readonly RequestOption[],
): StructuredCallResult<T> {
  if (options.length === 0) return result;
  const named = [...options, ...(result.leftOut ?? [])];
  return { ...result, leftOut: REQUEST_OPTIONS.filter((option) => named.includes(option)) };
}

function turnDown(model: unknown, option: RequestOption) {
  if (!model || typeof model !== 'object') return;
  const refused = turnedDown.get(model) ?? new Set<RequestOption>();
  refused.add(option);
  turnedDown.set(model, refused);
}

/**
 * One model call that must return JSON matching `schema`. The finish reason
 * is classified first (refusal, truncation), then the JSON is parsed by us so
 * invalid JSON and schema mismatches stay distinguishable. A call without an
 * answer in its time limit is given up as `timeout`. A request waits its turn
 * at the gate of its service and model (service-gate.ts), and one the service
 * refuses as too many waits there and goes again: being too fast is not the
 * job's fault, and every job on that model of the service slows down together.
 * A failed call's `detail` leaves without the key of the model's service, which
 * a service may repeat in its answer. The model's own text, `data` and `raw`,
 * leaves as the service sent it. `errorBody` leaves without the key.
 */
export async function structuredCall<S extends z.ZodType>(
  opts: StructuredCallOptions<S>,
): Promise<StructuredCallResult<z.infer<S>>> {
  // The caller may put another model into its options while the call waits: the model asked is
  // the one whose key is taken out.
  const call = { ...opts };
  return keyFree(call.model, await gatedCall(call));
}

function keyFree<T>(model: unknown, result: StructuredCallResult<T>): StructuredCallResult<T> {
  if (result.kind === 'ok') return result;
  const detail = withoutKeyOf(model, result.classified.detail);
  return { ...result, classified: { ...result.classified, detail } };
}

async function gatedCall<S extends z.ZodType>(
  opts: StructuredCallOptions<S>,
): Promise<StructuredCallResult<z.infer<S>>> {
  const gate = gateOf(opts.model);
  if (!gate) return callOnce(opts);
  for (let refusals = 1; ; refusals++) {
    await gate.pass(opts.signal);
    const result = await callOnce(opts, gate);
    if (result.kind === 'ok' || result.classified.errorClass !== 'rate_limit') return result;
    gate.refused(result.classified.retryAfterMs, result.classified.perMinute);
    if (refusals >= RATE_REFUSALS || opts.signal?.aborted) return result;
  }
}

/**
 * The end of a call's time limit: the answer or the end of the limit,
 * whichever comes first. The request is aborted, and the call ends even if
 * the abort does not reach the service.
 */
function deadline(limitMs: number): {
  expired: Promise<never>;
  signal: AbortSignal;
  clear: () => void;
} {
  const limit = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const reason = new DOMException(`no answer in ${limitMs} ms`, 'TimeoutError');
      limit.abort(reason);
      reject(reason);
    }, limitMs);
  });
  return { expired, signal: limit.signal, clear: () => clearTimeout(timer) };
}

/** The model's whole answer as the stream ended it: how it finished, its text, and what the service said beside. */
interface WholeAnswer {
  finishReason: string;
  providerMetadata: unknown;
  text: string;
  tokens: Pick<CallUsage, 'inputTokens' | 'cachedInputTokens' | 'outputTokens'>;
  headers: Record<string, string> | undefined;
}

/** What a request has heard so far: the answer's text as far as it was read, and the first failure the SDK told, the service's own or the connection's. */
interface Heard {
  text: string;
  failure?: { error: unknown };
}

/** What one request of a call is sent beside the call's own options. */
interface CallRequest {
  providerOptions: ProviderOptions | undefined;
  maxOutputTokens: number;
  abortSignal: AbortSignal;
  /** Filled as the answer comes, so a call cut short still has what came before. */
  heard: Heard;
}

/**
 * The options of a request that asks the service for the schema itself.
 * OpenAI's strict mode wants every field of a schema in `required`, and zod
 * leaves an optional field out of it, so every schema with one would be
 * refused as a wrong request; the schema reads the answer all the same.
 */
function withoutStrictSchema(options: ProviderOptions | undefined): ProviderOptions {
  return { ...options, openai: { ...options?.openai, strictJsonSchema: false } };
}

/**
 * Gathers the answer's text from the SDK's stream before the SDK reads it as an object. Asked for
 * an object, the SDK hands text on to `onChunk` only when its partial reading of the JSON changes,
 * and the rest at the text's end: of prose, of an answer in a code fence and of JSON past its
 * first fault, a call cut short would keep nothing or only the start. The model's reasoning is
 * another kind of part and is not gathered. The option's name is experimental in the SDK's
 * version in use; the rows of a call cut short whose shape is asked natively fail when it stops
 * working.
 */
function textGatherer(heard: Heard): StreamTextTransform<ToolSet> {
  return () =>
    new TransformStream<TextStreamPart<ToolSet>, TextStreamPart<ToolSet>>({
      transform(part, controller) {
        if (part.type === 'text-delta') heard.text += part.text;
        controller.enqueue(part);
      },
    });
}

/**
 * Asks the model once and reads its whole answer from the stream. The SDK
 * does not reject with the service's error: a request that failed rejects
 * with a NoOutputGeneratedError, and an error inside the stream ends it with
 * the finish reason `error`. The service's own error reaches `onError` only
 * (without one the SDK prints it to the console), so that is the one thrown.
 */
async function wholeAnswer<S extends z.ZodType>(
  opts: StructuredCallOptions<S>,
  request: CallRequest,
): Promise<WholeAnswer> {
  const isShapeInPrompt = opts.structured === 'prompt';
  // The shape goes in the same one system message, so the cache mark stays at its end.
  const system = isShapeInPrompt
    ? `${opts.system}\n\n${shapeInstruction(opts.shown ?? opts.schema)}`
    : opts.system;
  const providerOptions = isShapeInPrompt
    ? request.providerOptions
    : withoutStrictSchema(request.providerOptions);
  const stream = streamText({
    model: opts.model as LanguageModel,
    instructions: cachedSystem(system),
    prompt: opts.user,
    ...(isShapeInPrompt ? {} : { output: Output.object({ schema: opts.schema }) }),
    ...(opts.temperature === null ? {} : { temperature: opts.temperature ?? DEFAULT_TEMPERATURE }),
    maxOutputTokens: request.maxOutputTokens,
    maxRetries: 0,
    ...(providerOptions ? { providerOptions } : {}),
    abortSignal: request.abortSignal,
    experimental_transform: textGatherer(request.heard),
    onError: ({ error }) => {
      request.heard.failure ??= { error };
    },
  });
  try {
    const { text, finishReason, providerMetadata, usage, response } = await stream.finalStep;
    if (request.heard.failure) throw request.heard.failure.error;
    return {
      finishReason,
      providerMetadata,
      text,
      tokens: {
        inputTokens: usage.inputTokens,
        cachedInputTokens: usage.inputTokenDetails.cacheReadTokens,
        outputTokens: usage.outputTokens,
      },
      headers: response.headers,
    };
  } catch (error) {
    // On an abort the caught error is the signal's reason.
    throw request.heard.failure ? request.heard.failure.error : error;
  }
}

/** The answer's text as a failed result keeps it: no `raw` at all when no text came. */
function keptText(text: string): { raw?: string } {
  return text === '' ? {} : { raw: text };
}

/** What the service sent with a thrown failure, without the key of the model's service. */
function keptBody(model: unknown, error: unknown): { errorBody?: string } {
  const body = answerOf(error);
  return body === undefined ? {} : { errorBody: withoutKeyOf(model, body) };
}

/**
 * Whether the thrown value is the caller's own stop: the signal is aborted and the value is the
 * signal's reason. The SDK rejects with the reason itself, whatever it holds and wherever the stop
 * came; the rows of a stop while the request is out hold it to that.
 */
function isStopOf(error: unknown, signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true && Object.is(error, signal.reason);
}

/**
 * A call its caller stopped, with the text read before. The reason of a stop is the caller's own
 * value; no service sent it, so nothing is read from it: no class, no refused option, no word of
 * the service's pace.
 */
function stoppedResult(ms: number, text: string): StructuredCallResult<never> {
  return {
    kind: 'failed',
    classified: { errorClass: 'transient', detail: STOPPED_DETAIL },
    usage: { ms },
    ...keptText(text),
  };
}

/** What the model's whole answer is: a refusal or truncation by how it finished, else its JSON, or why that cannot be used. */
function readAnswer<S extends z.ZodType>(
  answer: WholeAnswer,
  schema: S,
  usage: CallUsage,
): StructuredCallResult<z.infer<S>> {
  const raw = JSON.stringify(answer.providerMetadata ?? {}).match(
    /"(?:finishReason|blockReason|stop_reason)":"([^"]+)"/,
  )?.[1];
  const finish = classifyFinish(answer.finishReason, raw);
  if (finish) return { kind: 'failed', classified: finish, usage, ...keptText(answer.text) };
  const parsed = parseStructured(answer.text, schema);
  if (parsed.ok) return { kind: 'ok', data: parsed.data, usage };
  return { kind: 'failed', classified: parsed.classified, usage, ...keptText(answer.text) };
}

/**
 * The whole milliseconds since `started`, a reading of `performance.now()`: the wall clock may be
 * set back during a call, and the log keeps a time that is negative or no whole number as 0.
 */
function msSince(started: number): number {
  return Math.round(performance.now() - started);
}

/** The call asked without the options its model turned down before, and again without one it turns down now. */
async function callOnce<S extends z.ZodType>(
  opts: StructuredCallOptions<S>,
  gate: Gate | null = null,
): Promise<StructuredCallResult<z.infer<S>>> {
  // Stopped before it began, or while it waited at the gate: nothing is sent.
  if (opts.signal?.aborted) return stoppedResult(0, '');
  const { kept, leftOut } = withoutTurnedDown(opts.model, opts.providerOptions);
  return withLeftOut(await requestOnce({ ...opts, providerOptions: kept }, gate), leftOut);
}

/**
 * `gate`: the call went through the gate of its service and model, which waits
 * out a 429 for every call to that model of the service and hears what each
 * answer says of the limit. The SDK's own retries would ask again behind the
 * gate's back, so they are off; a network failure goes back to the caller,
 * which tries again as it does for any transient error.
 */
async function requestOnce<S extends z.ZodType>(
  opts: StructuredCallOptions<S>,
  gate: Gate | null,
): Promise<StructuredCallResult<z.infer<S>>> {
  const { providerOptions } = opts;
  const started = performance.now();
  const isReasoningRefused = turnedDownBy(opts.model)?.has('reasoning') === true;
  const answerLimit = opts.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS;
  // The model's thinking counts against the limit (provider-factory.ts): with its room on top, the answer keeps the step's.
  const maxOutputTokens =
    answerLimit +
    thinkingRoom(providerOptions, { model: opts.model, isReasoningRefused, answerLimit });
  const limitMs = opts.timeoutMs ?? callTimeLimit(maxOutputTokens);
  const limit = deadline(limitMs);
  const heard: Heard = { text: '' };
  // The run's stop is the run's; only the limit makes a timeout.
  const timedOut = (): StructuredCallResult<z.infer<S>> | null =>
    limit.signal.aborted && !opts.signal?.aborted
      ? {
          kind: 'failed',
          classified: {
            errorClass: 'timeout',
            detail: `no answer in ${Math.round(limitMs / 1000)} s`,
            waitedMs: limitMs,
          },
          usage: { ms: msSince(started) },
          ...keptText(heard.text),
          ...(heard.failure ? keptBody(opts.model, heard.failure.error) : {}),
        }
      : null;
  try {
    // Streamed, though only the whole answer is read: Node's fetch drops a request
    // that brings no byte for five minutes, and a model that thinks long before it
    // answers sends none, while a stream begins at once.
    const answer = wholeAnswer(opts, {
      providerOptions,
      maxOutputTokens,
      abortSignal: opts.signal ? AbortSignal.any([opts.signal, limit.signal]) : limit.signal,
      heard,
    });
    // Once the limit has ended the call, the aborted request's own failure is no news.
    answer.catch(() => {});
    const result = await Promise.race([answer, limit.expired]);
    const late = timedOut();
    if (late) return late;
    // A service tells how much is left with every answer, not only when it refuses.
    gate?.heard(rateHeaders(result.headers));
    const usage = { ...result.tokens, ms: msSince(started) };
    return readAnswer(result, opts.schema, usage);
  } catch (error) {
    const late = timedOut();
    if (late) return late;
    if (isStopOf(error, opts.signal)) return stoppedResult(msSince(started), heard.text);
    // Flex turned down for this model or for now, or a reasoning effort the
    // model does not take: the same call without that option, a request like
    // any other at the gate. Flex with no room now (a 429) may have room for
    // the next call; a model that does not take an option never will.
    const refused = optionRefused(error);
    const plainer = refused ? withoutOption(providerOptions, refused) : providerOptions;
    if (refused && plainer !== providerOptions) {
      const isNoRoomNow = (error as { statusCode?: unknown }).statusCode === 429;
      if (!isNoRoomNow) turnDown(opts.model, refused);
      const refusedMs = msSince(started);
      await gate?.pass(opts.signal);
      const again = await callOnce({ ...opts, providerOptions: plainer }, gate);
      const usage = { ...again.usage, ms: refusedMs + again.usage.ms };
      return withLeftOut({ ...again, usage }, [refused]);
    }
    const classified = classifyThrown(error);
    // A failed answer may tell of the limit too (an overloaded service's 503
    // and its Retry-After); one that tells nothing, as a proxy's error page,
    // leaves what the answers before it said. A refusal over the rate is held
    // by the gate's own `refused` (structuredCall), which a pause heard first
    // would take for the same burst.
    const told = rateHeaders(
      (error as { responseHeaders?: Record<string, string> } | null)?.responseHeaders,
    );
    const tellsLimit = told.waitMs !== undefined || told.gapMs !== undefined;
    const isOverRate = classified.errorClass === 'rate_limit';
    if (tellsLimit && !isOverRate) gate?.heard(told);
    const ms = msSince(started);
    return {
      kind: 'failed',
      classified:
        classified.errorClass === 'timeout' ? { ...classified, waitedMs: ms } : classified,
      usage: { ms },
      ...keptText(heard.text),
      ...keptBody(opts.model, error),
    };
  } finally {
    limit.clear();
  }
}
