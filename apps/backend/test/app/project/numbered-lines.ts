import type { StubChatAnswer, StubRequest } from '@mythori/data/test-service/index.ts';

const CHUNK_HEADING = '# Chunk to translate\n';
/** A line of the chunk: its number, its kind, its speaker when it has one, and its text. */
const ROW = /^(\d+)\. \[\w+\] (?:\(speaker: .*?\) )?(.*)$/;

/** A line a request for a translation asks for. */
interface NumberedLine {
  n: number;
  source: string;
}

/** The lines a request to the stand-in of a service asks for, as its prompt numbers them. */
export function numberedLines({ body }: StubRequest): NumberedLine[] {
  const { messages = [] } = (body ?? {}) as { messages?: { role: string; content: string }[] };
  const prompt = messages.findLast(({ role }) => role === 'user')?.content ?? '';
  const [, chunk = ''] = prompt.split(CHUNK_HEADING);
  const [rows = ''] = chunk.split('\n\n');
  return rows.split('\n').flatMap((row) => {
    const [, n, source] = ROW.exec(row) ?? [];
    return n === undefined || source === undefined ? [] : [{ n: Number(n), source }];
  });
}

/** An answer with a text for each of the lines, as a translator is asked for it. */
export function answerWith(items: readonly { n: number; text: string }[]): StubChatAnswer {
  return { kind: 'text', content: JSON.stringify({ items }) };
}
