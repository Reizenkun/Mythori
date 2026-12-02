import { z } from 'zod';

export const serviceKind = z.enum([
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'openai-compatible',
]);

/** How a service is asked for an answer that fits a schema: by the service's own means, or through the prompt. */
export const structuredMode = z.enum(['native', 'prompt']);

export const serviceStatus = z.enum(['ok', 'error', 'unchecked']);
