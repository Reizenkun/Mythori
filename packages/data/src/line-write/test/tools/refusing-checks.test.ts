import {
  LINE_ISSUE_FOUND_LIMIT,
  lineRefusedChecks,
} from '@mythori/shared/contract/projects-api.ts';
import { TRANSLATION_MAX_CHARACTERS } from '@mythori/shared/schemas/project/projects.ts';
import { describe, expect, test } from 'vitest';
import { refusingIssues } from '../../tools/refusing-checks.ts';

/** What the checks find in the text, for the pair of languages written as `ja>ru`. */
function issuesIn(pair: string, text: string, source = 'source') {
  const [sourceLanguage = '', language = ''] = pair.split('>');
  return refusingIssues({ text, source, sourceLanguage, language });
}

const letter = (found: string) => ({ code: 'line.source_left', found });
const mark = (found: string) => ({ code: 'line.request_mark', found });

describe('letters of the original', () => {
  test.each([
    ['ja>ru', 'Включи 灯り', '灯'],
    ['ja>zh-Hans', '把灯打开よ', 'よ'],
    ['ko>ja', '明かりを켜', '켜'],
    ['ru>en', 'Turn on the свет', 'с'],
    ['ar>pt-BR', 'Acenda a ضوء', 'ض'],
  ])('left in a translation %s are found by the first of them: %s', (pair, text, found) => {
    expect(issuesIn(pair, text)).toEqual([letter(found)]);
  });

  test.each([
    ['ja>ru', 'Включи свет, Mio!'],
    ['ja>zh-Hans', '把灯打开'],
    ['ko>ja', '明かりをつけて'],
    ['ru>en', 'Turn on the light'],
    ['ar>pt-BR', 'Acenda a luz'],
    ['ru>uk', 'Увімкни світло'],
  ])('are not found in a clean translation %s: %s', (pair, text) => {
    expect(issuesIn(pair, text)).toEqual([]);
  });

  test('are none for an original in Latin letters: every language writes names in them', () => {
    expect(issuesIn('en>ru', 'Turn on the light')).toEqual([]);
    expect(issuesIn('pt-BR>ko', 'Acenda a luz')).toEqual([]);
  });

  test.each(['ja>ru', 'ja>zh-Hans'])(
    'are none in marks alone, the long-vowel mark of kana among them: %s',
    (pair) => {
      for (const text of ['ーー!', 'ー'.repeat(8), 'ｰ']) {
        expect(issuesIn(pair, text)).toEqual([]);
      }
    },
  );

  test.each([
    ['Урааー', 'ー'],
    ['あーー', 'あ'],
    ['灯', '灯'],
  ])(
    'are found in a text with a word beside such a mark, or in a word alone: %s',
    (text, found) => {
      expect(issuesIn('ja>ru', text)).toEqual([letter(found)]);
    },
  );

  // Kept on purpose, and not to be told from a word left untranslated: a human saves such a text
  // against the check.
  test.each([
    ['a face drawn with kana', 'ja>ru', 'ヽ(´ー｀)ノ Ура', 'ヽ'],
    ['a word explained by its hanja', 'ja>ko', '이야기(物語)가 시작된다', '物'],
    ['a letter as a symbol', 'el>en', 'The angle α', 'α'],
  ])('are found also where they are right: %s', (_, pair, text, found) => {
    expect(issuesIn(pair, text)).toEqual([letter(found)]);
  });
});

describe('a mark of the request', () => {
  test.each([
    ['ja>ru', '3. [dialogue] (speaker: Mio) Включи свет', '3. [dialogue] (speaker: Mio)'],
    ['en>ko', '[narration] 비가 온다', '[narration]'],
  ])('is found, whatever the languages: %s', (pair, text, found) => {
    expect(issuesIn(pair, text)).toEqual([mark(found)]);
  });

  test('is none where the original opens with the same', () => {
    expect(issuesIn('ja>ru', '[system] Запуск', '[system] 起動')).toEqual([]);
  });

  test('comes after the letters when the text has both', () => {
    const issues = [letter('灯'), mark('[choice]')];
    expect(issuesIn('ja>ru', '[choice] Включи 灯り')).toEqual(issues);
  });

  test('is named by its beginning when it is long, never by half a character', () => {
    const issues = issuesIn('en>ru', `(speaker: ${'😀'.repeat(200)}) Привет`);
    const found = `(speaker: ${'😀'.repeat(LINE_ISSUE_FOUND_LIMIT - '(speaker: '.length)}`;
    expect(issues).toEqual([mark(found)]);
    expect(lineRefusedChecks.parse(issues)).toEqual(issues);
  });
});

test('the longest text of a line is checked within two seconds, whatever it repeats', () => {
  const filled = (unit: string) => unit.repeat(TRANSLATION_MAX_CHARACTERS / unit.length);
  const texts = [
    ['kana', filled('あ')],
    ['letters at home', filled('я')],
    ['letters of several scripts', filled('aяあ漢')],
    ['long-vowel marks', filled('ー')],
    ['long-vowel marks and a letter', `${filled('ー')}я`],
    ['spaces and a letter', `${filled(' ')}я`],
    ['a mark as long as the text', `[dialogue,${filled('я')}]`],
    ['a mark that does not close', `[dialogue,${filled('я')}`],
  ] as const;
  for (const pair of ['ja>ru', 'ja>zh-Hans', 'ru>en', 'en>ru']) {
    for (const [name, text] of texts) {
      const startedAt = performance.now();
      issuesIn(pair, text);
      const elapsedMs = performance.now() - startedAt;
      expect(elapsedMs, `${name}, ${pair}`).toBeLessThan(2000);
    }
  }
});
