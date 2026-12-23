import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { checkOutput, checkShape } from '../../../src/schemas/project/translation-check.ts';

const mark = { n: 3, kind: 'fact', problem: 'Орвин is a man.', hint: 'Use «пришёл».' };

describe('the marks a model leaves on the lines it checked', () => {
  test('a prompt shows every field as required, and no null', () => {
    const shown = z.toJSONSchema(checkShape);
    expect(shown).toMatchObject({
      properties: {
        issues: {
          items: {
            properties: {
              n: { type: 'integer' },
              kind: { enum: ['fact', 'meaning', 'language'] },
              problem: { type: 'string' },
              hint: { type: 'string' },
            },
            required: ['n', 'kind', 'problem', 'hint'],
          },
        },
        needsEditor: { type: 'boolean' },
        why: { type: 'string' },
      },
      required: ['issues', 'needsEditor', 'why'],
    });
    expect(JSON.stringify(shown)).not.toContain('null');
  });

  test('an answer in the shape a prompt shows is read as it stands', () => {
    const answer = { issues: [mark], needsEditor: true, why: 'Several lines read stiff.' };
    expect(checkShape.parse(answer)).toEqual(answer);
    expect(checkOutput.parse(answer)).toEqual(answer);
  });

  test.each([
    ['left out', {}],
    ['null', { needsEditor: null, why: null }],
  ])('are read when what the program does not keep is %s', (_, rest) => {
    expect(checkOutput.parse({ issues: [mark], ...rest }).issues).toEqual([mark]);
  });

  test.each([
    ['a null character in the problem', { problem: 'Орвин\u0000 is a man.' }],
    ['a null character in the hint', { hint: '\u0000' }],
    ['half of a surrogate pair in the hint', { hint: 'Use \ud83c.' }],
    ['a kind nobody asked for', { kind: 'style' }],
  ])('are not read with %s', (_, wrong) => {
    expect(checkOutput.safeParse({ issues: [{ ...mark, ...wrong }] }).success).toBe(false);
  });
});
