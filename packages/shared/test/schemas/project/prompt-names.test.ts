import { describe, expect, test } from 'vitest';
import {
  PROMPT_NAME_ALIASES_LIMIT,
  PROMPT_NAMES_LIMIT,
  promptNames,
} from '../../../src/schemas/project/prompt-names.ts';
import type { PromptName } from '../../../src/types/project/prompt-names.ts';

const character: PromptName = {
  kind: 'character',
  source: '아키',
  aliases: ['아키 선배'],
  target: 'Aki',
  note: 'female; speaks curtly',
  mentionNote: 'female',
};
const term: PromptName = {
  kind: 'term',
  source: 'Old Mill',
  aliases: [],
  target: null,
  note: null,
  mentionNote: null,
};

describe('promptNames', () => {
  test('takes a character, a term with no agreed translation, and no names at all', () => {
    expect(promptNames.parse([character, term])).toEqual([character, term]);
    expect(promptNames.parse([])).toEqual([]);
  });

  test('takes as many names and aliases as the limits', () => {
    const aliases = Array(PROMPT_NAME_ALIASES_LIMIT).fill('Mill');
    const names = Array(PROMPT_NAMES_LIMIT).fill({ ...term, aliases });
    expect(promptNames.safeParse(names).success).toBe(true);
  });

  test('refuses one name past the limit', () => {
    expect(promptNames.safeParse(Array(PROMPT_NAMES_LIMIT + 1).fill(term)).success).toBe(false);
  });

  test.each([
    { name: 'a field it does not know', changed: { gender: 'female' } },
    { name: 'a kind it does not know', changed: { kind: 'place' } },
    { name: 'no word on the translation', changed: { target: undefined } },
    {
      name: 'one alias past the limit',
      changed: { aliases: Array(PROMPT_NAME_ALIASES_LIMIT + 1).fill('Mill') },
    },
    { name: 'a source the database cannot keep', changed: { source: 'Mill\u0000' } },
    { name: 'an alias the database cannot keep', changed: { aliases: ['Mill\uD83D'] } },
    { name: 'a translation the database cannot keep', changed: { target: '\u0000' } },
    { name: 'a note the database cannot keep', changed: { note: '\uDE00' } },
    { name: 'no word on the note of a mention', changed: { mentionNote: undefined } },
    { name: 'a note of a mention the database cannot keep', changed: { mentionNote: '\u0000' } },
  ])('refuses $name', ({ changed }) => {
    expect(promptNames.safeParse([{ ...term, ...changed }]).success).toBe(false);
  });
});
