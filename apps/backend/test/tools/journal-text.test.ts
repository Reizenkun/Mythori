import { describe, expect, test } from 'vitest';
import { recordBody } from '../../src/tools/journal-text.ts';

describe('recordBody', () => {
  test.each([
    { name: 'no line break', text: 'a', body: 'a' },
    { name: 'a line feed', text: 'a\nb', body: 'a\n  b' },
    { name: 'a carriage return with a line feed', text: 'a\r\nb', body: 'a\n  b' },
    { name: 'a carriage return alone', text: 'a\rb', body: 'a\n  b' },
    { name: 'line feeds at the end', text: 'a\n\n', body: 'a' },
    { name: 'pairs at the end', text: 'a\r\n\r\n', body: 'a' },
    { name: 'nothing but a line break', text: '\n', body: '' },
    { name: 'an empty line inside', text: 'a\n\nb', body: 'a\n  \n  b' },
    { name: 'no text at all', text: '', body: '' },
  ])('$name', ({ text, body }) => {
    expect(recordBody(text)).toBe(body);
  });
});
