import { expect, test } from 'vitest';
import { z } from 'zod';
import { castOutput, castShape } from '../../../src/schemas/project/cast.ts';

test('a character answered outside the shape reads as unknown, and the others keep their answers', () => {
  const answer = {
    characters: [
      { id: 'Velna', gender: 'f', line: 3 },
      { id: 'Орвин', gender: 'other', line: 5 },
      { id: '小夏', gender: 'unknown', line: null },
    ],
  };
  expect(castOutput.parse(answer).characters).toEqual([
    { id: 'Velna', gender: 'f', line: 3 },
    { id: 'Орвин', gender: 'unknown', line: 5 },
    { id: '小夏', gender: 'unknown', line: 0 },
  ]);
});

test('a prompt shows every field as required, and no value an unreadable one falls back to', () => {
  const shown = z.toJSONSchema(castShape);
  expect(shown).toMatchObject({
    properties: {
      characters: {
        items: {
          properties: {
            id: { type: 'string' },
            gender: { enum: ['m', 'f', 'unknown'] },
            line: {
              type: 'integer',
              description: 'The number of the line that shows it; 0 with "unknown"',
            },
          },
          required: ['id', 'gender', 'line'],
        },
      },
    },
  });
  expect(JSON.stringify(shown)).not.toContain('"default"');
});

test('an answer in the shape a prompt shows is read as it stands', () => {
  const answer = { characters: [{ id: 'Velna', gender: 'f', line: 3 }] };
  expect(castShape.parse(answer)).toEqual(answer);
  expect(castOutput.parse(answer)).toEqual(answer);
});
