import type { UnderlyingSource } from 'node:stream/web';
import { describe, expect, test } from 'vitest';
import { readFrames } from '../../tools/read-frames.ts';

// Short, so that a row that reaches the limit ends quickly.
const LIMIT_MS = 20;

// A character of three bytes in UTF-8.
const EURO = String.fromCodePoint(0x20ac);

type BodyChunk = string | Uint8Array;

function overLimit(text: string): Error {
  return new Error(`The read took over ${LIMIT_MS} ms. Read so far: ${JSON.stringify(text)}`);
}

function responseOf(source: UnderlyingSource<BodyChunk>): Response {
  const body = new ReadableStream<BodyChunk>(source);
  // app.handle() answers with a body of strings; Response's type admits bytes only.
  return new Response(body as ReadableStream<Uint8Array>);
}

// A response whose body the test writes chunk by chunk.
function writtenBody() {
  const source: { controller: ReadableStreamDefaultController<BodyChunk> | null } = {
    controller: null,
  };
  const response = responseOf({
    start(controller) {
      source.controller = controller;
    },
  });
  const { controller } = source;
  if (controller === null) {
    throw new Error('A readable stream starts its source as it is made.');
  }
  return {
    response,
    send: (chunk: BodyChunk): void => {
      controller.enqueue(chunk);
    },
    end: (): void => {
      controller.close();
    },
  };
}

describe('readFrames: until', () => {
  test('gives the whole frames once the condition holds, without the frame still written', async () => {
    const body = writtenBody();
    body.send('event: a\ndata: 1\n\nevent: b\ndata: 2\n\nevent: c\nda');
    const frames = await readFrames(body.response).until((read) => read.length >= 2);
    expect(frames).toEqual(['event: a\ndata: 1', 'event: b\ndata: 2']);
  });

  test('gives a frame cut between two chunks whole once its end arrives, on a second call', async () => {
    const body = writtenBody();
    const reader = readFrames(body.response);
    body.send('event: a\ndata: 1\n\nevent: b\nda');
    expect(await reader.until((read) => read.length >= 1)).toEqual(['event: a\ndata: 1']);
    body.send('ta: 2\n\n');
    const frames = await reader.until((read) => read.length >= 2);
    expect(frames).toEqual(['event: a\ndata: 1', 'event: b\ndata: 2']);
  });

  test('reads a character whose bytes are cut between two chunks whole', async () => {
    const body = writtenBody();
    const bytes = new TextEncoder().encode(`data: ${EURO}\n\n`);
    const cut = bytes.indexOf(0xe2) + 1;
    body.send(bytes.slice(0, cut));
    body.send(bytes.slice(cut));
    const frames = await readFrames(body.response).until((read) => read.length >= 1);
    expect(frames).toEqual([`data: ${EURO}`]);
  });

  test('gives the frames read when the body ends before the condition holds', async () => {
    const body = writtenBody();
    body.send('data: 1\n\n');
    body.end();
    const frames = await readFrames(body.response).until((read) => read.length >= 5, LIMIT_MS);
    expect(frames).toEqual(['data: 1']);
  });

  test('rejects at the limit with the text read so far, the unfinished frame included', async () => {
    const body = writtenBody();
    body.send('data: 1\n\ndata: 2');
    const reading = readFrames(body.response).until((read) => read.length >= 2, LIMIT_MS);
    await expect(reading).rejects.toThrow(overLimit('data: 1\n\ndata: 2'));
  });

  // Each read finds a chunk at once and wins its race against the timer, so only the clock read
  // before the read ends it.
  test('rejects at the limit a body that always has a chunk ready', async () => {
    const response = responseOf({
      pull(controller) {
        controller.enqueue('x');
      },
    });
    const reading = readFrames(response).until((read) => read.length >= 1, LIMIT_MS);
    await expect(reading).rejects.toThrow(/^The read took over 20 ms\. Read so far: "x+"$/);
  });

  test('takes, after a rejection, the chunk the cut-off read waited for', async () => {
    const body = writtenBody();
    const reader = readFrames(body.response);
    await expect(reader.until((read) => read.length >= 1, LIMIT_MS)).rejects.toThrow(overLimit(''));
    body.send('data: 1\n\n');
    expect(await reader.until((read) => read.length >= 1)).toEqual(['data: 1']);
  });

  test('throws for a response without a body', () => {
    expect(() => readFrames(new Response(null))).toThrow(new Error('The response has no body.'));
  });
});

describe('readFrames: toEnd', () => {
  test('gives every frame once the body ends', async () => {
    const body = writtenBody();
    body.send('data: 1\n\ndata: 2\n\n');
    body.end();
    expect(await readFrames(body.response).toEnd()).toEqual(['data: 1', 'data: 2']);
  });

  test('rejects at the limit while the body stays open', async () => {
    const body = writtenBody();
    body.send('data: 1\n\n');
    await expect(readFrames(body.response).toEnd(LIMIT_MS)).rejects.toThrow(
      overLimit('data: 1\n\n'),
    );
  });
});
