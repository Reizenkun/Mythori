import type { ReasoningEffort } from '@mythori/shared/schemas/api.ts';
import type { ModelThinking } from './model-list.ts';

/** One option of a call: a value, or a setting of a few values (Claude's thinking, Gemini's thinkingConfig). */
export type OptionValue =
  | string
  | number
  | boolean
  | { [field: string]: string | number | boolean };

/** A call's providerOptions by AI SDK provider. */
export type ProviderOptions = Record<string, Record<string, OptionValue>>;

export type ProviderKind =
  | 'anthropic'
  | 'openai'
  | 'google'
  | 'openrouter'
  | 'openai-compatible'
  | 'github-copilot';

export interface ProviderConfig {
  kind: ProviderKind;
  name: string;
  baseUrl?: string | null;
  /** The service's key; none sends none, never a key from the program's environment. */
  apiKey?: string | null;
  headers?: Record<string, string>;
  /** Override for how JSON output is requested; see defaultStructuredMode. */
  structuredMode?: 'native' | 'prompt';
}

/**
 * Processing tier. "flex" is roughly half price on OpenRouter and OpenAI but
 * slower and may run out of capacity (more 429s, which the caller backs off).
 */
export type ServiceTier = 'flex' | 'priority' | 'default';

export interface CallParams {
  serviceTier?: ServiceTier | null;
  reasoning?: ReasoningEffort | null;
  /** How the model thinks, as the service's list says; absent when it says nothing. */
  thinking?: ModelThinking | null;
}
