// What a model endpoint answers (OpenAI-style chat, Anthropic's Messages,
// Gemini's streamGenerateContent), for tests that go through the real SDK.

/** `content` as Anthropic's Messages API streams it. */
export function claudeAnswer(content: string): Response {
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'm',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 1 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: content } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 5 },
    },
    { type: 'message_stop' },
  ];
  const text = events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
}

/** `content` as Gemini streams it. */
export function geminiAnswer(content: string): Response {
  const chunk = {
    candidates: [
      { content: { parts: [{ text: content }], role: 'model' }, finishReason: 'STOP', index: 0 },
    ],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5, totalTokenCount: 10 },
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

/** A server-sent event stream of `events`, closed the way OpenAI closes it. */
export function sse(events: unknown[]): Response {
  const text = [
    ...events.map((event) => `data: ${JSON.stringify(event)}\n\n`),
    'data: [DONE]\n\n',
  ].join('');
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
}

/** `content` as the answer to `request`: streamed when the request asks for a stream, as the app's calls do, else whole. */
export function chatAnswer(
  request: Record<string, unknown>,
  content: string,
  finish = 'stop',
): Response {
  const usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 };
  const head = { id: 'x', created: 0, model: 'm' };
  if (!request.stream) {
    const whole = {
      ...head,
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }],
      usage,
    };
    return new Response(JSON.stringify(whole), { headers: { 'content-type': 'application/json' } });
  }
  return sse([
    {
      ...head,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      ...head,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      usage,
    },
  ]);
}
