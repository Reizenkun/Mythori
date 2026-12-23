import { expect, test } from 'vitest';
import { z } from 'zod';
import { translationChunkOutput, translationChunkShape } from '../../src/schemas/translation.ts';

test('a prompt shows the number, the text and the join with the next line, and no null', () => {
  const shown = z.toJSONSchema(translationChunkShape);
  expect(shown).toMatchObject({
    properties: {
      items: {
        items: {
          properties: {
            n: { type: 'integer' },
            text: { type: 'string' },
            mergeWithNext: { type: 'boolean' },
          },
          required: ['n', 'text'],
        },
      },
    },
  });
  const text = JSON.stringify(shown);
  expect(text).not.toContain('null');
  expect(text).not.toContain('"from"');
  expect(text).not.toContain('"note"');
});

test('an answer in the shape a prompt shows is read by the schema of the answer', () => {
  const answer = {
    items: [
      { n: 1, text: 'Bom dia.' },
      { n: 2, text: 'Até logo.', mergeWithNext: true },
    ],
  };
  expect(translationChunkShape.parse(answer)).toEqual(answer);
  expect(translationChunkOutput.parse(answer)).toEqual(answer);
});
