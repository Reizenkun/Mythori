import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { parseStructured } from '../../tools/classify-error.ts';
import { elapsedMs, HOSTILE_LIMIT_MS } from '../elapsed.ts';

describe('a fence around an answer', () => {
  const schema = z.object({ a: z.number() });
  const answer = '{"a":1}';
  const fence = '```';
  const spaces = ' '.repeat(120_000);
  const read = (text: string) => {
    const result = parseStructured(text, schema);
    return result.ok ? result.data : result.classified;
  };

  // The pattern that took the fence off began again at every space of a run:
  // an answer followed by 120,000 spaces and a letter took 6 seconds.
  test.each([
    ['an answer, then spaces and a letter', `${answer}${spaces}x`],
    ['a fence around spaces and a letter', `${fence}json${spaces}x${spaces}${fence}`],
    ['backticks alone', '`'.repeat(120_000)],
  ])('%s: read in time, and no JSON', (_, text) => {
    let result: ReturnType<typeof read> | undefined;
    const took = elapsedMs(() => {
      result = read(text);
    });
    expect(took).toBeLessThan(HOSTILE_LIMIT_MS);
    expect(result).toMatchObject({ errorClass: 'invalid_json' });
  });

  test.each([
    ['bare', answer],
    ['with space around it', `  ${answer}\n`],
    ['after a byte order mark', `﻿${answer}`],
    ['fenced as json', `${fence}json\n${answer}\n${fence}`],
    ['fenced', `${fence}\n${answer}\n${fence}`],
    ['fenced as json on one line', `${fence}json${answer}${fence}`],
    ['fenced on one line', `${fence}${answer}${fence}`],
    ['fenced as json, with Windows line ends', `${fence}json\r\n${answer}\r\n${fence}`],
    [
      'fenced as json, with blank lines and spaces',
      `\n${fence}json   \n\n  ${answer}  \n\n  ${fence}\n`,
    ],
    ['an opening fence alone', `${fence}json\n${answer}`],
    ['a closing fence alone', `${answer}\n${fence}`],
  ])('%s is read', (_, text) => {
    expect(read(text)).toEqual({ a: 1 });
  });

  test.each([
    ['a space before the language', `${fence} json\n${answer}\n${fence}`, `json\n${answer}`],
    ['the language in capitals', `${fence}JSON\n${answer}\n${fence}`, `JSON\n${answer}`],
    ['another language that begins as json', `${fence}jsonc\n${answer}\n${fence}`, `c\n${answer}`],
    ['another language', `${fence}js\n${answer}\n${fence}`, `js\n${answer}`],
    [
      'words before the fence',
      `Here it is:\n${fence}json\n${answer}\n${fence}`,
      `Here it is:\n${fence}json\n${answer}`,
    ],
    [
      'words after the fence',
      `${fence}json\n${answer}\n${fence}\nDone.`,
      `${answer}\n${fence}\nDone.`,
    ],
    ['four backticks', `${fence}\`json\n${answer}\n${fence}\``, `\`json\n${answer}\n\``],
    ['two closing fences', `${fence}json\n${answer}\n${fence}\n${fence}`, `${answer}\n${fence}`],
    ['a fence alone', fence, ''],
    ['two fences', `${fence}${fence}`, ''],
    ['an empty fence as json', `${fence}json${fence}`, ''],
    ['an opening fence as json and nothing', `${fence}json`, ''],
    ['nothing', '', ''],
    ['spaces', '   ', ''],
    ['a letter after the answer', `${answer}   x`, `${answer}   x`],
    ['two backticks after the answer', `${answer} \`\``, `${answer} \`\``],
    ['broken JSON in a fence', `${fence}json\n{"a":1\n${fence}`, '{"a":1'],
  ])('%s is no JSON, and the detail shows what was read', (_, text, detail) => {
    expect(read(text)).toEqual({ errorClass: 'invalid_json', detail });
  });

  test('JSON of the wrong shape in a fence breaks the schema', () => {
    expect(read(`${fence}json\n{"a":"one"}\n${fence}`)).toMatchObject({
      errorClass: 'schema_violation',
    });
  });
});
