import type { AnyElysia } from 'elysia';
import { expect } from 'vitest';
import type { JournalWrite } from '../types/unexpected-error.ts';

// Stands for an error's text that must stay out of the answer: a query's parameter may be a
// service key's cipher.
export const MARKER = 'cipher-0f9e8d7c6b5a';

export const UNEXPECTED_BODY = { error: { code: 'server.unexpected' } };

interface Answer {
  status: number;
  contentType: string | null;
  headers: Headers;
  text: string;
}

export function journal() {
  const records: string[] = [];
  const write: JournalWrite = (text) => {
    records.push(text);
  };
  return { records, write };
}

export function fail(text: string): never {
  throw new Error(text);
}

export async function answerOf(response: Response): Promise<Answer> {
  const text = await response.text();
  const contentType = response.headers.get('content-type');
  return { status: response.status, contentType, headers: response.headers, text };
}

export async function send(app: AnyElysia, path: string, init: RequestInit = {}): Promise<Answer> {
  return answerOf(await app.handle(new Request(`http://localhost${path}`, init)));
}

export function expectUnexpectedAnswer(answer: Answer): void {
  expect(answer.status).toBe(500);
  expect(answer.contentType).toContain('application/json');
  expect(JSON.parse(answer.text)).toEqual(UNEXPECTED_BODY);
  expect(answer.text).not.toContain(MARKER);
}
