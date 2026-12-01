export interface ModelInfo {
  id: string;
  name: string | null;
  contextLength: number | null;
  maxOutputTokens: number | null;
  /** USD per million tokens. */
  pricing: { input: number | null; output: number | null; cacheRead: number | null } | null;
  /** Whether the user's plan covers the model (nano-gpt reports this). */
  subscription: 'included' | 'billed' | null;
  /** Processing tiers the model accepts (e.g. "flex"), when the provider says; null if unknown. */
  serviceTiers: string[] | null;
  /** The model reads images, when the provider says; null (or absent) if unknown. */
  vision?: boolean | null;
  /** The reasoning efforts the model takes, when the provider says ([] when it takes none); null (or absent) if unknown. */
  reasoningEfforts?: string[] | null;
  /** The model reasons before it answers, from a list that says so and names no effort; null (or absent) if unknown. */
  reasons?: boolean | null;
  /** The model answers in a JSON schema the request gives (structured output), when the provider says; null (or absent) if unknown. */
  structured?: boolean | null;
  /** How a Claude model thinks, when the Anthropic list says; null (or absent) if unknown. */
  thinking?: ModelThinking | null;
}

/** The `thinking.type` values a Claude model accepts and the efforts it takes, low to max ([] for none). */
export interface ModelThinking {
  adaptive: boolean;
  enabled: boolean;
  disabled: boolean;
  betweenTools: boolean;
  efforts: string[];
}
