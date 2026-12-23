import { describe, expect, test } from 'vitest';
import { castSystemPrompt, castUserPrompt } from '../../tools/cast-prompt.ts';

describe('the question of who is who', () => {
  test('names both languages, and its words are the ones agreed on', () => {
    expect(
      castSystemPrompt({ sourceLang: 'Velnish', targetLang: 'Low Tarric' }),
    ).toBe(`You read what a game in Velnish says of its characters, for a translation into Low Tarric, where verbs and adjectives can agree with a person's gender.
Each character below comes with numbered lines from the game: what describes them, what others say of them, what they say themselves.
Return JSON: {"characters":[{"id":"…","gender":"m","line":3}]} with one item per character, "m", "f" or "unknown".
- A gender needs a line that shows it about this very person: a pronoun for them, a word such as girl or father, a form of speech that marks it. "line" is that line's number.
- A name shows nothing, and a pronoun in a line may be somebody else's: read who it is about.
- Nothing shows it: "unknown", with line 0. A wrong gender would go through the whole translation; unknown costs nothing.`);
  });

  test('names each character, with the other names they go by, and numbers their lines', () => {
    const prompt = castUserPrompt([
      {
        id: 'Player',
        names: ['Player', '<player>', 'Кэп'],
        lines: [
          { n: 1, id: 'line a', text: 'Hello, <player>!' },
          { n: 2, id: 'line b', text: 'Кэп устал.' },
        ],
      },
      { id: '小夏', names: ['小夏'], lines: [{ n: 3, id: 'line c', text: '小夏が来た。' }] },
    ]);
    expect(prompt).toBe(`# Player (also <player>, Кэп)
1. Hello, <player>!
2. Кэп устал.

# 小夏
3. 小夏が来た。`);
  });
});
