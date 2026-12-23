import { describe, expect, test } from 'vitest';
import {
  isCjk,
  knownLanguages,
  languageName,
  scriptOf,
  writingOf,
} from '../../src/writing/index.ts';

// How each target language is written: its script from the tag, the letters
// and punctuation a font must draw, its quotes, letter width and line breaks.

describe('script of a language tag', () => {
  test.each([
    ['ru', 'Cyrl'],
    ['uk', 'Cyrl'],
    ['en', 'Latn'],
    ['de', 'Latn'],
    ['vi', 'Latn'],
    ['sr-Latn', 'Latn'],
    ['el', 'Grek'],
    ['zh', 'Hans'],
    ['zh-Hans', 'Hans'],
    ['zh-TW', 'Hant'],
    ['ja', 'Jpan'],
    ['ko', 'Kore'],
    ['ar', 'Arab'],
    ['fa', 'Arab'],
    ['he', 'Hebr'],
    ['th', 'Thai'],
    ['hi', 'Deva'],
  ])('%s is written in %s', (tag, script) => {
    expect(scriptOf(tag)).toBe(script);
    expect(writingOf(tag).script).toBe(script);
  });

  test('a tag no script can be found for is written like English', () => {
    expect(scriptOf('not a tag')).toBeNull();
    for (const tag of ['not a tag', 'xx', 'tlh']) {
      const w = writingOf(tag);
      expect(w.script).toBe('Latn');
      expect(w.letters).toBe(writingOf('en').letters);
    }
  });
});

describe('letters and punctuation a font must draw', () => {
  const sample = (tag: string) => writingOf(tag).sample;

  test.each([
    ['ru', 'АБВЖЯабвжяЁё', '«»„“—…'],
    ['uk', 'ҐЄІЇґєії', '«»—’'],
    ['en', 'AZaz', '“”‘’—…'],
    ['de', 'ÄÖÜäöüß', '„“‚‘'],
    ['fr', 'ÇÉÈŒçéèœ', '«»'],
    ['pl', 'ĄĘŁŚŻąęłśż', '„”'],
    ['vi', 'ĂÂĐÊÔƠƯăâđêôơưẠẶẬỆỘỢỰỴạặậệộợựỵ', '“”'],
    ['tr', 'ĞİŞğış', '“”'],
    ['zh-Hans', '这们说国个时', '，。、？！“”《》'],
    ['zh-Hant', '這們說國個時', '，。、？！「」『』'],
    ['ja', 'あいうアイウー日本', '、。「」『』…'],
    ['ko', '가나다한글', '“”…'],
    ['ar', 'ابتثءة', '،؛؟«»'],
    ['fa', 'پچژگکی', '،؟'],
    ['th', 'กขคง', '“”'],
    ['hy', 'Աաֆև', '«»'],
    // Modern Georgian only, none of the older alphabets fonts often lack.
    ['ka', 'აბგჰ', '„“'],
  ])('%s', (tag, letters, punctuation) => {
    for (const ch of letters + punctuation) expect(sample(tag)).toContain(ch);
  });

  test('Latin samples hold no Cyrillic and Cyrillic ones no Latin letters', () => {
    for (const tag of ['en', 'de', 'vi', 'pt-BR'])
      expect(sample(tag)).not.toMatch(/\p{Script=Cyrillic}/u);
    for (const tag of ['ru', 'uk', 'sr', 'bg']) expect(sample(tag)).not.toMatch(/[A-Za-z]/);
  });

  test('simplified and traditional Chinese ask for their own forms', () => {
    expect(sample('zh-Hans')).not.toContain('這');
    expect(sample('zh-Hant')).not.toContain('这');
  });

  test("a language's own letters come first", () => {
    expect(writingOf('de').letters.startsWith('ÄÖÜäöüß')).toBe(true);
    expect(writingOf('ru').letters.startsWith('ЁЪЫЭёъыэ')).toBe(true);
  });

  test('a script without a table takes its letters from Unicode', () => {
    // Bengali: vowels, consonants and signs, without the rare letter at the block's start.
    const bengali = writingOf('bn');
    expect(bengali.script).toBe('Beng');
    expect(bengali.letters).toContain('অ');
    expect(bengali.letters).toContain('ক');
    expect(bengali.letters).not.toContain(String.fromCharCode(0x980));
    expect(writingOf('am').letters.length).toBeGreaterThan(20);
  });
});

describe('quotes, letter width and line breaks', () => {
  test.each([
    ['ru', '«»', '„“'],
    ['en', '“”', '‘’'],
    ['de', '„“', '‚‘'],
    ['fr', '«»', '“”'],
    ['zh-Hans', '“”', '‘’'],
    ['zh-Hant', '「」', '『』'],
    ['ja', '「」', '『』'],
    ['ko', '“”', '‘’'],
  ])('%s quotes with %s and %s', (tag, outer, inner) => {
    const { quotes } = writingOf(tag);
    expect(quotes.outer.join('')).toBe(outer);
    expect(quotes.inner.join('')).toBe(inner);
  });

  test('CJK and Hangul letters are a full em, alphabets about half', () => {
    for (const tag of ['zh-Hans', 'zh-Hant', 'ja', 'ko']) expect(writingOf(tag).em).toBe(1);
    for (const tag of ['en', 'de', 'vi', 'ru', 'el', 'ar']) {
      expect(writingOf(tag).em).toBeGreaterThanOrEqual(0.45);
      expect(writingOf(tag).em).toBeLessThan(0.65);
    }
  });

  test('lines break at spaces, between any characters for Chinese and Japanese, at dictionary words for Thai', () => {
    expect(['ru', 'en', 'vi', 'ko', 'ar'].map((t) => writingOf(t).wrap)).toEqual([
      'spaces',
      'spaces',
      'spaces',
      'spaces',
      'spaces',
    ]);
    expect(['zh-Hans', 'zh-Hant', 'ja'].map((t) => writingOf(t).wrap)).toEqual([
      'anywhere',
      'anywhere',
      'anywhere',
    ]);
    expect(['th', 'lo', 'km', 'my'].map((t) => writingOf(t).wrap)).toEqual([
      'words',
      'words',
      'words',
      'words',
    ]);
    expect(isCjk(writingOf('ja'))).toBe(true);
    expect(isCjk(writingOf('ko'))).toBe(false);
  });

  test('names in English for the prompts', () => {
    expect(languageName('ru')).toBe('Russian');
    expect(languageName('zh-Hans')).toBe('Simplified Chinese');
    expect(languageName('vi')).toBe('Vietnamese');
    expect(writingOf('de').name).toBe('German');
    expect(languageName('not a tag')).toBe('not a tag');
  });
});

describe('the mark that ends a statement, and the comma', () => {
  test.each([
    ['ru', '.', ','],
    ['en', '.', ','],
    ['ko', '.', ','],
    ['el', '.', ','],
    ['he', '.', ','],
    ['ka', '.', ','],
    ['zh-Hans', '。', '，'],
    ['zh-Hant', '。', '，'],
    ['ja', '。', '、'],
    ['ar', '.', '،'],
    // Urdu, written in the Arabic script, ends a sentence with a mark of its own.
    ['ur', '۔', '،'],
    ['hi', '।', ','],
    ['hy', '։', ','],
    ['my', '။', '၊'],
    // Thai and Lao end a sentence with no mark.
    ['th', '', ','],
    ['lo', '', ','],
    // Amharic: its script is not in the tables.
    ['am', '.', ','],
  ])('%s: "%s" and "%s"', (tag, fullStop, comma) => {
    expect([writingOf(tag).fullStop, writingOf(tag).comma]).toEqual([fullStop, comma]);
  });

  test('every language offered to a project has the marks its writing uses', () => {
    const all = (tags: string, fullStop: string, comma: string) =>
      Object.fromEntries(tags.split(' ').map((tag) => [tag, [fullStop, comma]]));
    const offered = knownLanguages().map((tag) => [
      tag,
      [writingOf(tag).fullStop, writingOf(tag).comma],
    ]);
    expect(Object.fromEntries(offered)).toEqual({
      ...all('en de fr es pt it ca nl pl cs sk hu ro hr bs sr-Latn sl lt lv et fi sv', '.', ','),
      ...all('da nb nn no is tr az vi eo ru uk be bg sr mk kk ky mn tg tt', '.', ','),
      ...all('ko el he ka gu ta te kn ml', '.', ','),
      ...all('zh-Hans zh-Hant', '。', '，'),
      ...all('ja', '。', '、'),
      ...all('hi bn pa or', '।', ','),
      ...all('km', '។', ','),
      ...all('my', '။', '၊'),
      ...all('hy', '։', ','),
      ...all('ar fa', '.', '،'),
      ...all('ur', '۔', '،'),
      ...all('th lo', '', ','),
    });
  });

  test('a mark of its own is among the punctuation of the language, and is no rule of it', () => {
    for (const tag of knownLanguages()) {
      const { fullStop, comma, punctuation, rules } = writingOf(tag);
      for (const mark of [fullStop, comma].filter((m) => m !== '' && m !== '.' && m !== ','))
        expect([tag, punctuation]).toEqual([tag, expect.stringContaining(mark)]);
      expect(Object.keys(rules)).not.toContain('fullStop');
      expect(Object.keys(rules)).not.toContain('comma');
    }
  });
});

describe("a language's own ways", () => {
  test('only the languages that have them', () => {
    expect(writingOf('ru').rules).toMatchObject({ twoDotsAfterMark: true, questionFirst: true });
    expect(writingOf('fr').rules.spacedPunctuation).toBe(true);
    expect(writingOf('de').rules).toEqual({});
    // A Cyrillic language the tables do not know takes the Russian letters for its fonts, not Russian's rules.
    expect(writingOf('ab').letters).toContain('Ё');
    expect(writingOf('ab').rules).toEqual({});
    expect(writingOf('xx').rules).toEqual({});
  });

  test('every language the tables know can be chosen, each written in its own script', () => {
    const known = knownLanguages();
    for (const tag of [
      'ru',
      'en',
      'zh-Hans',
      'zh-Hant',
      'ko',
      'ja',
      'de',
      'ar',
      'th',
      'hi',
      'uk',
      'sr',
      'sr-Latn',
      'vi',
    ])
      expect(known).toContain(tag);
    expect(new Set(known).size).toBe(known.length);
    expect(writingOf('sr-Latn').script).toBe('Latn');
    // Each is a tag the app writes by its own script, never a fallback to English letters.
    for (const tag of known.filter((tag) => !tag.startsWith('en')))
      expect([tag, writingOf(tag).letters]).not.toEqual([tag, writingOf('en').letters]);
  });

  test('the Unicode scripts a check reads letters by, and the language itself', () => {
    expect(writingOf('ja').scripts).toEqual(['Hani', 'Hira', 'Kana']);
    expect(writingOf('ko').scripts).toEqual(['Hang']);
    expect(writingOf('zh-Hant').scripts).toEqual(['Hani']);
    expect(writingOf('ru').scripts).toEqual(['Cyrl']);
    expect(writingOf('bn').scripts).toEqual(['Beng']);
    expect(writingOf('zh-Hans').language).toBe('zh');
    expect(writingOf('pt-BR').language).toBe('pt');
  });
});
