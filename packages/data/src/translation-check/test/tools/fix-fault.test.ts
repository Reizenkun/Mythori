import { TRANSLATION_MAX_CHARACTERS } from '@mythori/shared/schemas/project/projects.ts';
import type { LineIssue } from '@mythori/shared/types/project/projects-api.ts';
import { describe, expect, test } from 'vitest';
import { fixFault, tokensKept } from '../../tools/fix-fault.ts';

const current = '<b>Он</b> ушла, {name}.';
const tokens = ['<b>', '</b>', '{name}'];
const nothingFound = (): LineIssue[] => [];
const bothFound = (): LineIssue[] => [
  { code: 'line.request_mark', found: '[narration]' },
  { code: 'line.source_left', found: '門' },
];

describe("what code finds wrong with a line's new text", () => {
  // Each text has the faults of the rows below it too, as far as one text can: the first is named.
  test.each([
    ['no text in the answer', undefined, 'no_answer'],
    ['a blank text', ' \n', 'text_refused'],
    ['a text the database refuses', '\u0000', 'text_refused'],
    ['a text too long to keep', 'а'.repeat(TRANSLATION_MAX_CHARACTERS + 1), 'text_refused'],
    ['the text the notes are on', ` ${current}\n`, 'unchanged'],
    ['a text that lost a mark of the game', '<b>Она</b> ушла.', 'tokens_changed'],
    ['a text a check of every line refuses', '<b>Она</b> ушла, {name}.', 'line.request_mark'],
  ])('%s', (_, text, fault) => {
    expect(fixFault({ text, current, tokens, issues: bothFound })).toBe(fault);
  });

  test('nothing in a text that may be written', () => {
    const text = '<b>Она</b> ушла, {name}.';
    expect(fixFault({ text, current, tokens, issues: nothingFound })).toBeNull();
  });

  test('the checks are asked about the text as the model gave it', () => {
    const seen: string[] = [];
    const issues = (text: string): LineIssue[] => {
      seen.push(text);
      return [];
    };
    fixFault({ text: ' Sie ging.', current: 'Er ging.', tokens: [], issues });
    expect(seen).toEqual([' Sie ging.']);
  });
});

describe('the marks the game reads', () => {
  test.each([
    ['are where they were moved to', ['[n]', '%s'], '[n]%s인가요?', '%s 맞나요?[n]', true],
    ['are counted, not only found', ['[n]'], '[n]안녕[n]', '[n]안녕하세요', false],
    ['may stand twice where they did', ['[n]'], '[n]안녕[n]', '[n]안녕하세요[n]', true],
    ['may not be added', ['[n]'], 'Hallo.', 'Hallo.[n]', false],
    ['may be missing where they were', ['[n]', '%s'], 'Hallo, %s.', 'Guten Tag, %s.', true],
    ['are nothing to a line without any', [], 'Hallo [n]', 'Guten Tag', true],
  ])('%s', (_, marks, before, next, isKept) => {
    expect(tokensKept(marks, before, next)).toBe(isKept);
  });
});
