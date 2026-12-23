import { BUNDLE_LINE_TOKENS_LIMIT } from '@mythori/shared/contract/project-bundle.ts';
import {
  LINE_ISSUE_FOUND_LIMIT,
  lineRefusedChecks,
} from '@mythori/shared/contract/projects-api.ts';
import { TRANSLATION_MAX_CHARACTERS } from '@mythori/shared/schemas/project/projects.ts';
import { describe, expect, test } from 'vitest';
import { refusingIssues } from '../../tools/refusing-checks.ts';

/** What a line has beside its translation. */
interface Original {
  source?: string;
  tokens?: readonly string[];
}

/** What the checks find in the text, for the pair of languages written as `ja>ru`. */
function issuesIn(pair: string, text: string, { source = 'source', tokens = [] }: Original = {}) {
  const [sourceLanguage = '', language = ''] = pair.split('>');
  return refusingIssues({ text, source, tokens, sourceLanguage, language });
}

/**
 * How long the longest text with the most tokens may take. It took 1.2 s; the platform's own
 * search, whose time grows with what a token repeats, 20 s.
 */
const TOKENS_LIMIT_MS = 8000;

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

/** So many tokens of the form `<t0>`, each another one. */
const tokensOf = (count: number) => Array.from({ length: count }, (_, index) => `<t${index}>`);

describe('the tokens of the line', () => {
  test.each([
    ['ja>ru', 'Доброе утро, [主人公].', ['[主人公]']],
    ['ja>ru', '<color=赤>Опасно</color>', ['<color=赤>', '</color>']],
    ['ja>ru', '%名前% засмеялся', ['%名前%']],
    ['ja>ko', '{主人公} 왔다', ['{主人公}']],
    ['ja>ru', '@名前@ засмеялся', ['@名前@']],
    ['ja>ru', '\\N[主人公] пришёл', ['\\N[主人公]']],
    ['ru>en', '[имя], hello', ['[имя]']],
    // One token is the beginning of the other.
    ['ja>ru', '＄主人公２ и ＄主人公', ['＄主人公', '＄主人公２']],
    ['ja>ru', '＄主人公２ и ＄主人公', ['＄主人公２', '＄主人公']],
    // Places that overlap, of one token and of two.
    ['ja>ru', '名名名 и', ['名名']],
    ['ja>ru', 'あいあ и', ['あい', 'いあ']],
    ['ja>ru', '[主人公]', ['[主人公]']],
    ['ja>ru', '[主人公]ー', ['[主人公]']],
  ])('are no letters left of the original %s: %s', (pair, text, tokens) => {
    expect(issuesIn(pair, text, { tokens })).toEqual([]);
  });

  test.each([
    ['a token the line does not list', 'Доброе утро, [主人公].', [], '主'],
    ['a token changed inside', 'Доброе утро, [主人公さん].', ['[主人公]'], '主'],
    ['a word elsewhere', 'Доброе утро, [主人公]. おはよう', ['[主人公]'], 'お'],
    ['a letter right after a token', '%名前%名 засмеялся', ['%名前%'], '名'],
    ['a letter right before a token', '名%名前% засмеялся', ['%名前%'], '名'],
    ['a letter between tokens', '[主人公][主人公]あ[主人公]', ['[主人公]'], 'あ'],
    ['a letter after places that overlap', 'あいあう и', ['あい', 'いあ'], 'う'],
    ['a rare letter beside a token that holds it', '𠮷野 и 𠮷', ['𠮷野'], '𠮷'],
    ['a letter beside an empty token', 'Приветあ', [''], 'あ'],
    // What a removal brings together was no token in the text as written.
    ['a token around another', '[主<b>人公] пришёл', ['<b>', '[主人公]'], '主'],
    ['a token around another, listed first', '[主<b>人公] пришёл', ['[主人公]', '<b>'], '主'],
    ['a token made of two others', '<<b>名> пришёл', ['<b>', '<名>'], '名'],
  ])('cover no letter but their own: %s', (_, text, tokens, found) => {
    expect(issuesIn('ja>ru', text, { tokens })).toEqual([letter(found)]);
  });

  test('are read as far as a line can list them, a repeated one once', () => {
    const text = '%名前% засмеялся';
    const last = '%名前%';
    const others = tokensOf(BUNDLE_LINE_TOKENS_LIMIT);
    expect(issuesIn('ja>ru', text, { tokens: [...others.slice(1), last] })).toEqual([]);
    expect(issuesIn('ja>ru', text, { tokens: [...others, last] })).toEqual([letter('名')]);
    const repeated = Array.from({ length: 2 * BUNDLE_LINE_TOKENS_LIMIT }, () => '<b>');
    expect(issuesIn('ja>ru', text, { tokens: [...repeated, last] })).toEqual([]);
  });

  test('hide no mark of the request', () => {
    const tokens = ['[dialogue]'];
    expect(issuesIn('ja>ru', '[dialogue] Привет', { tokens })).toEqual([mark('[dialogue]')]);
  });

  test('are found in the longest text within seconds, as many as a line can list', () => {
    const filled = (unit: string) => unit.repeat(TRANSLATION_MAX_CHARACTERS / unit.length);
    const tokensBy = (made: (index: number) => string) =>
      Array.from({ length: BUNDLE_LINE_TOKENS_LIMIT }, (_, index) => made(index));
    const cases = [
      ['runs of one letter', filled('あ'), tokensBy((index) => 'あ'.repeat(index + 1)), []],
      [
        'runs another letter breaks',
        filled('あ'),
        tokensBy((index) => `${'あ'.repeat(500)}い${'あ'.repeat(index)}`),
        [letter('あ')],
      ],
      [
        'pairs with an end the text lacks',
        filled('あい'),
        tokensBy((index) => `${'あい'.repeat(index + 1)}う`),
        [letter('あ')],
      ],
    ] as const;
    for (const [name, text, tokens, issues] of cases) {
      const startedAt = performance.now();
      const found = issuesIn('ja>ru', text, { tokens });
      const elapsedMs = performance.now() - startedAt;
      expect(found, name).toEqual(issues);
      expect(elapsedMs, name).toBeLessThan(TOKENS_LIMIT_MS);
    }
  }, 30_000);
});

describe('a mark of the request', () => {
  test.each([
    ['ja>ru', '3. [dialogue] (speaker: Mio) Включи свет', '3. [dialogue] (speaker: Mio)'],
    ['en>ko', '[narration] 비가 온다', '[narration]'],
  ])('is found, whatever the languages: %s', (pair, text, found) => {
    expect(issuesIn(pair, text)).toEqual([mark(found)]);
  });

  test('is none where the original opens with the same', () => {
    expect(issuesIn('ja>ru', '[system] Запуск', { source: '[system] 起動' })).toEqual([]);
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
