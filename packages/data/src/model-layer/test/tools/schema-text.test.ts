import { expect, test } from 'vitest';
import { z } from 'zod';
import { shapeInstruction } from '../../tools/schema-text.ts';

// A model that takes no schema in the request reads the answer's shape in the
// system prompt. The library wrote the whole schema there as it converts it:
// with the draft it follows, a ban on other keys in every object, the largest
// integer a number may be, and every field any request might ask for. For a
// translation that was 770 characters in every request, of which 331 say what
// the request asks (2026-11-11).

test('what a schema says of a field stays: its description, its limits, a field named like the bookkeeping', () => {
  const text = shapeInstruction(
    z.object({
      maximum: z.number().max(5),
      $schema: z.string().max(300).describe('Where the schema lives'),
      additionalProperties: z.boolean(),
    }),
  );
  expect(text).toContain('"maximum":{"type":"number","maximum":5}');
  expect(text).toContain(
    '"$schema":{"type":"string","maxLength":300,"description":"Where the schema lives"}',
  );
  expect(text).toContain('"additionalProperties":{"type":"boolean"}');
  expect(text).toContain('"required":["maximum","$schema","additionalProperties"]');
});
