import { MockLanguageModelV4 } from 'ai/test';
import type { ScriptedReply } from '../types/mock.ts';

// Offline models for tests and the packaging spike.

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};

type Generate = MockLanguageModelV4['doGenerate'];
type Answer = Awaited<ReturnType<Generate>>;
type Streamed = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = Streamed['stream'] extends ReadableStream<infer P> ? P : never;

/** The answer a model would give whole, as it streams it: text and reasoning in parts, then how it finished. */
function streamOf(answer: Answer): Streamed {
  const parts: StreamPart[] = [{ type: 'stream-start', warnings: answer.warnings }];
  answer.content.forEach((part, i) => {
    const id = String(i);
    if (part.type === 'text')
      parts.push(
        { type: 'text-start', id },
        { type: 'text-delta', id, delta: part.text },
        { type: 'text-end', id },
      );
    if (part.type === 'reasoning')
      parts.push(
        { type: 'reasoning-start', id },
        { type: 'reasoning-delta', id, delta: part.text },
        { type: 'reasoning-end', id },
      );
  });
  parts.push({
    type: 'finish',
    finishReason: answer.finishReason,
    usage: answer.usage,
    ...(answer.providerMetadata ? { providerMetadata: answer.providerMetadata } : {}),
  });
  return {
    stream: new ReadableStream<StreamPart>({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    }),
  };
}

/**
 * A model for tests that answers through `doGenerate`, and with the same
 * answer when asked for a stream, as the app asks (structured-call.ts).
 */
export function mockModel({
  doGenerate,
  ...rest
}: {
  provider?: string;
  modelId?: string;
  doGenerate: Generate;
}): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    ...rest,
    doGenerate,
    doStream: async (options) => streamOf(await doGenerate(options)),
  });
}

/**
 * Answers by looking at the request: `handler` gets the system prompt and the
 * user message and decides the reply, including refusals and truncation.
 */
export function scriptedModel(
  handler: (req: { system: string; user: string }) => ScriptedReply,
  modelId = 'mock-scripted',
) {
  return mockModel({
    provider: 'mock',
    modelId,
    doGenerate: async (options) => {
      const system = options.prompt
        .filter((m) => m.role === 'system')
        .map((m) => m.content as string)
        .join('\n');
      const user = options.prompt
        .filter((m) => m.role === 'user')
        .flatMap((m) => (m.content as { type: string; text?: string }[]).map((p) => p.text ?? ''))
        .join('\n');
      const reply = handler({ system, user });
      const text = 'json' in reply ? JSON.stringify(reply.json) : (reply.text ?? '');
      const finish = 'finish' in reply ? reply.finish : 'stop';
      return {
        content: [{ type: 'text', text }],
        finishReason: { unified: finish, raw: finish === 'content-filter' ? 'refusal' : finish },
        usage,
        warnings: [],
      };
    },
  });
}
