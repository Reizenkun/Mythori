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

export type StructuredCallResult<T> =
  | { kind: 'ok'; data: T; usage: CallUsage }
  /**
   * `raw`: the answer's own text as the service sent it, as far as it came, when the call failed:
   * not JSON, another shape, cut by its length, refused, ended early, or a stream that failed after
   * some text. It is the model's text, kept whole for the reading of lines, so the service's key is
   * not taken out of it: what is stored or shown of it goes through `withoutKeyOf` first.
   *
   * `errorBody`: what the service sent with a failure in place of an answer: the body of an error
   * answer, or an error event of the stream, at most `ERROR_BODY_MAX_CHARACTERS`, without the
   * service's key.
   *
   * Each is absent when nothing of it came.
   */
  | {
      kind: 'failed';
      classified: Classified;
      usage: CallUsage;
      raw?: string;
      errorBody?: string;
    };
