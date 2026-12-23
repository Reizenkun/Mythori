import type { z } from 'zod';
import type { Classified } from './classify-error.ts';
import type { ProviderOptions } from './provider-factory.ts';

export interface StructuredCallOptions<S extends z.ZodType> {
  model: unknown;
  system: string;
  user: string;
  schema: S;
  /**
   * The shape a prompt shows the model, when it is narrower than `schema`:
   * what every request of this kind is asked for. A field only some requests
   * ask for is asked there in the request's own words, and read by `schema`.
   */
  shown?: z.ZodType;
  /** Unset: DEFAULT_TEMPERATURE; null: none is sent, for a model that takes none. */
  temperature?: number | null;
  maxOutputTokens?: number;
  /** native: provider JSON mode; prompt: schema described in the system prompt. */
  structured?: 'native' | 'prompt';
  /** Provider-specific request fields, e.g. from providerOptionsFor (service tier). */
  providerOptions?: ProviderOptions;
  signal?: AbortSignal;
  /** How long to wait for the answer; `callTimeLimit` of the output limit when unset. */
  timeoutMs?: number;
}

/** The system prompt as a call sends it: its text, marked as the end of what a service may keep in its prompt cache (`cachedSystem`). */
export interface CallSystem {
  role: 'system';
  content: string;
  providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } };
}

export interface CallUsage {
  inputTokens?: number;
  /** Of inputTokens, those the provider read from its prompt cache. */
  cachedInputTokens?: number;
  outputTokens?: number;
  ms: number;
}

/** An option of a request that a service can turn down while it answers the same call without it. */
export type RequestOption = 'tier' | 'reasoning';

/**
 * `leftOut`, of either result: the options its request went without because the service turned them
 * down, in this call or in an earlier one of the same model. Each is named once, the tier first.
 * The key is absent when every option the call was given was sent.
 */
export type StructuredCallResult<T> =
  | { kind: 'ok'; data: T; usage: CallUsage; leftOut?: RequestOption[] }
  /**
   * `raw`: the model's own text as far as this program read it, when the call failed: an answer
   * that is not JSON, has another shape, was cut by its length or was refused; a stream that
   * ended early or failed after some text; a call that its time limit or its caller stopped
   * after some text. The model's reasoning is not in it. It is kept as it came, for the reading
   * of lines: nothing here takes the service's key out of it, or out of the lines read from it.
   * A caller that stores or shows the text takes the key out itself, with `withoutKeyOf` and the
   * model it called.
   *
   * A call its caller stopped fails as `transient` with the detail `STOPPED_DETAIL`, whatever the
   * stop's reason holds; the caller tells a stop by its own signal.
   *
   * `errorBody`: what the service told of a failure: the body of an error answer; the first error
   * event of the stream: as the SDK read it, written anew as JSON, or its own text when it is no
   * JSON; or the whole body of an answer with a good status that is no stream of events: one that
   * ended under `NO_STREAM_BODY_MAX_BYTES` with no line of an event's data. At most
   * `ERROR_BODY_MAX_CHARACTERS`. It can come beside `raw`, when the failure came after some text.
   * The service's key is taken out with `withoutKeyOf`: a piece of it under 8 characters can stay,
   * also at the end of a cut body. For a request refused before it was sent, it is the refused
   * value of the call's own options.
   *
   * Both are of the call's last request: a request asked again (a refusal over the rate, a
   * request option turned down) leaves nothing of the one before.
   *
   * An absent field means that none was read, not that the service sent none. Not read: an error
   * event in another service's form that comes first in a stream of the anthropic kind; an answer
   * of that kind in plain text, when the SDK asks the model through a tool (asked natively, a
   * name it does not know as Claude's or an older Claude): even a whole and right one ends as
   * `invalid_json`; a body that is no stream of events and holds a line that begins with `data:`
   * or is `data` alone, or that reaches `NO_STREAM_BODY_MAX_BYTES`: it goes to the SDK, which reads
   * an event only from its `data` lines, so what the other lines say is lost, and what a `data`
   * line says is read as an event and may be lost too; a body, text or an error event not yet whole
   * when the connection broke, the time limit ended or the call was stopped, the part already read
   * included; a failure deeper than four causes. Neither field, nor the failure's `detail`, is made
   * fit for a database column: a null character or half of a surrogate pair stays as it came, and
   * the cut of `errorBody` or of `detail` can leave such a half.
   */
  | {
      kind: 'failed';
      classified: Classified;
      usage: CallUsage;
      raw?: string;
      errorBody?: string;
      leftOut?: RequestOption[];
    };
