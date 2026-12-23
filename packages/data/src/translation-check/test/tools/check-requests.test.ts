import { describe, expect, test } from 'vitest';
import { checkRequest, confirmRequest, fixRequest, noteOf } from '../../tools/check-requests.ts';
import type { CheckedLine } from '../../types/check.ts';

const sections = ['# Characters\n- ミラ → Mira: female', '# Glossary\n- 門 → le Portail'];

const spoken: CheckedLine = {
  n: 7,
  lineId: 'line g',
  kind: 'dialogue',
  speaker: 'Mira',
  source: '[n]、門へ行こう。',
  text: '[n], allons au portail.',
};
const narrated: CheckedLine = {
  n: 8,
  lineId: 'line h',
  kind: 'narration',
  speaker: null,
  source: '彼女は歩き出した。',
  text: 'Il se mit en marche.',
};

const wrongTerm = 'checker (fact): The glossary has another word. Hint: Use «le Portail».';
const wrongGender = 'checker (fact): Mira is a woman. Hint: Use «elle».';

describe('the requests of a check', () => {
  test('a mark is told as one note', () => {
    const mark = { kind: 'meaning', problem: '«Tor» is a gate.', hint: 'Use «дурак».' } as const;
    expect(noteOf(mark)).toBe('checker (meaning): «Tor» is a gate. Hint: Use «дурак».');
  });

  test('to check lines shows the facts, then each line over its translation', () => {
    expect(checkRequest(sections, [spoken, narrated])).toBe(`# Characters
- ミラ → Mira: female

# Glossary
- 門 → le Portail

# Lines to check
7. [Mira] [n]、門へ行こう。
   = [n], allons au portail.
8. 彼女は歩き出した。
   = Il se mit en marche.`);
  });

  test('a line nobody is named for shows what kind it is', () => {
    const line = { n: 1, lineId: 'line a', speaker: null, source: 'Weiter', text: 'Далее' };
    const rows = (['dialogue', 'choice', 'name', 'system', 'narration'] as const).map((kind) =>
      checkRequest([], [{ ...line, kind }]),
    );
    expect(rows).toEqual(
      ['[dialogue] ', '[choice] ', '[name] ', '[system] ', ''].map(
        (who) => `# Lines to check\n1. ${who}Weiter\n   = Далее`,
      ),
    );
  });

  test('to write lines anew shows the lines around them, then each line with its notes', () => {
    const asked = [
      { n: 7, notes: [wrongTerm] },
      { n: 8, notes: [wrongGender, 'checker (language): A note. Hint: A hint.'] },
    ];
    expect(fixRequest(sections, [spoken, narrated], asked)).toBe(`# Characters
- ミラ → Mira: female

# Glossary
- 門 → le Portail

# The scene as it stands (context; return none of these)
7. [Mira] [n]、門へ行こう。
   = [n], allons au portail.
8. 彼女は歩き出した。
   = Il se mit en marche.

# Lines to translate anew, each with its notes
## Line 7
- checker (fact): The glossary has another word. Hint: Use «le Portail».

## Line 8
- checker (fact): Mira is a woman. Hint: Use «elle».
- checker (language): A note. Hint: A hint.`);
  });

  test('to write a line anew once more shows the text that was not accepted', () => {
    const asked = [{ n: 8, notes: [wrongGender], tried: 'Elle se mit en route.' }];
    expect(
      fixRequest([], [narrated], asked),
    ).toBe(`# The scene as it stands (context; return none of these)
8. 彼女は歩き出した。
   = Il se mit en marche.

# Lines to translate anew, each with its notes
## Line 8
- checker (fact): Mira is a woman. Hint: Use «elle».
The translator's attempt, not accepted: Elle se mit en route.`);
  });

  test('to confirm new lines shows each with the text before, its notes and the new text', () => {
    const rows = [
      { line: spoken, notes: [wrongTerm], fixed: '[n], allons au Portail.' },
      { line: narrated, notes: [wrongGender], fixed: 'Elle se mit en marche.' },
    ];
    expect(confirmRequest(sections, rows)).toBe(`# Characters
- ミラ → Mira: female

# Glossary
- 門 → le Portail

## Line 7
Source: [Mira] [n]、門へ行こう。
Before: [n], allons au portail.
Note: checker (fact): The glossary has another word. Hint: Use «le Portail».
New: [n], allons au Portail.

## Line 8
Source: 彼女は歩き出した。
Before: Il se mit en marche.
Note: checker (fact): Mira is a woman. Hint: Use «elle».
New: Elle se mit en marche.`);
  });
});
