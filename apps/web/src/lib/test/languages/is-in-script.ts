import type { Locale } from 'yapyak';

const HANGUL = /\p{Script=Hangul}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Whether the text is written in the letters of the language. It cannot tell one Chinese script from the other. */
export function isInScript(language: Locale, text: string): boolean {
  switch (language) {
    case 'en':
      return /\p{Script=Latin}/u.test(text);
    case 'ko':
      return HANGUL.test(text);
    case 'ru':
      return /\p{Script=Cyrillic}/u.test(text);
    case 'zh-Hans':
      return /\p{Script=Han}/u.test(text) && !HANGUL.test(text) && !KANA.test(text);
  }
}
