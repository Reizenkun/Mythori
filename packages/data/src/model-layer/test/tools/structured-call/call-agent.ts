import { Agent } from '@mastra/core/agent';
import { ConsoleLogger } from '@mastra/core/logger';
import type { CallSystem } from '../../../types/structured-call.ts';

/** A failed request whose status is 429, as Mastra logs it: `{ error, runId, provider, modelId }`. */
const tooMany = (arg: unknown) => {
  const error =
    arg && typeof arg === 'object'
      ? (arg as { error?: { statusCode?: unknown } }).error
      : undefined;
  return error?.statusCode === 429;
};

/**
 * What the model calls' agents log through. Mastra prints every failed request
 * whole, a 429 too, before the app has seen it; the app waits a 429 out at the
 * service's gate (service-gate.ts), and the dump read as a crash in the
 * server's console. Those are left out; other failures still print.
 */
const agentLogger = new ConsoleLogger({
  name: 'Mastra',
  level: 'warn',
  filter: ({ args }) => !args.some(tooMany),
});

// The model and the system prompt both come from the request context: the
// user picks the model per pipeline step, and the prompt depends on project
// settings.
export const translatorAgent = new Agent({
  id: 'translator',
  name: 'Translator',
  instructions: ({ requestContext }) => requestContext.get('system') as CallSystem,
  model: ({ requestContext }) => requestContext.get('model') as never,
});

// Mastra's own dump of a 429 is left out: the service's gate waits it out (the logger above).
translatorAgent.__setLogger(agentLogger);
