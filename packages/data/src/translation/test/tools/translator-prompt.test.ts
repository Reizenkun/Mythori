import { lineKind } from '@mythori/shared/schemas/project/normalized.ts';
import { requestMark } from '@mythori/shared/validate/request-mark.ts';
import { describe, expect, test } from 'vitest';
import { translatorSystemPrompt, translatorUserPrompt } from '../../tools/translator-prompt.ts';

const JA_RU = {
  sourceLang: 'Japanese',
  targetLang: 'Russian',
  sourceTag: 'ja',
  targetTag: 'ru',
  styleGuide: '',
};
const JA_EN = {
  sourceLang: 'Japanese',
  targetLang: 'English',
  sourceTag: 'ja',
  targetTag: 'en',
  styleGuide: '',
};

describe('the translator prompt', () => {
  test('asks for made-up words by their effect and keeps transliteration for names', () => {
    const prompt = translatorSystemPrompt(JA_RU);
    expect(prompt).toContain(
      'A word, nickname or abbreviation a character makes up becomes one in Russian, made up the same way',
    );
    expect(prompt).toContain('transliterate only names of people and places');
  });

  test('adds the Russian conventions only for Russian', () => {
    expect(translatorSystemPrompt(JA_RU)).toContain('Always write ё');
    expect(translatorSystemPrompt(JA_EN)).not.toContain('Russian conventions');
  });

  test("asks for the target language's quotes", () => {
    expect(translatorSystemPrompt(JA_RU)).toContain(
      'wrap the translation in «…» (nested quotes as „…“)',
    );
    const english = translatorSystemPrompt(JA_EN);
    expect(english).toContain('wrap the translation in “…” (nested quotes as ‘…’)');
    expect(english).not.toContain('«');
    expect(translatorSystemPrompt({ ...JA_EN, targetLang: 'German', targetTag: 'de' })).toContain(
      '„…“',
    );
  });

  // The prompt for an English game once told the translator how to spell Japanese names.
  test('rules for Japanese names come only with a Japanese original, and no rule names one', () => {
    expect(translatorSystemPrompt(JA_RU)).toContain('Polivanov');
    const english = translatorSystemPrompt({ ...JA_RU, sourceLang: 'English', sourceTag: 'en' });
    expect(english).toContain('Always write ё');
    expect(english).not.toContain('Polivanov');
    expect(english).not.toContain('-сан');
    for (const prompt of [english, translatorSystemPrompt(JA_EN)]) {
      expect(prompt).not.toContain('Japanese sentence');
    }
  });

  test('the language is told by its tag, not by the name a prompt gives it', () => {
    expect(translatorSystemPrompt({ ...JA_RU, targetLang: 'русский' })).toContain('Always write ё');
    expect(translatorSystemPrompt({ ...JA_EN, targetLang: 'Russian' })).not.toContain(
      'Russian conventions',
    );
  });

  test("the project's own style guide comes last and wins", () => {
    const prompt = translatorSystemPrompt({ ...JA_RU, styleGuide: 'Без суффиксов.' });
    expect(prompt.trimEnd().endsWith('Без суффиксов.')).toBe(true);
    expect(prompt).toContain('takes priority over the rules above');
  });
});

describe('the request for a chunk', () => {
  test('lists the names, the lines before, the lines asked for and the lines after', () => {
    const prompt = translatorUserPrompt({
      characters: [
        { source: 'Mira', target: 'Mira-target', note: 'female; short sentences' },
        { source: 'Guard', target: 'Guard-target', note: null },
        { source: 'Voice', target: null, note: 'male' },
        { source: 'Crowd', target: null, note: null },
      ],
      glossary: [
        { source: 'Tower', target: 'Tower-target', note: 'a place' },
        { source: 'Gate', target: 'Gate-target', note: null },
      ],
      previous: [
        { speaker: 'Mira-target', source: 'Before 1', translation: 'Before-target 1' },
        { speaker: null, source: 'Before 2', translation: 'Before-target 2' },
      ],
      chunk: [
        { n: 1, kind: 'dialogue', speaker: 'Mira-target', source: 'Source 1' },
        { n: 2, kind: 'narration', speaker: null, source: 'Source 2' },
      ],
      following: [
        { speaker: 'Guard-target', source: 'After 1' },
        { speaker: null, source: 'After 2' },
      ],
    });
    expect(prompt).toBe(`# Characters
- Mira → Mira-target: female; short sentences
- Guard → Guard-target
- Voice: male
- Crowd

# Glossary
- Tower → Tower-target (a place)
- Gate → Gate-target

# Already translated (context, do not repeat)
(speaker: Mira-target) Before 1
  = Before-target 1
Before 2
  = Before-target 2

# Chunk to translate
1. [dialogue] (speaker: Mira-target) Source 1
2. [narration] Source 2

# What follows (context only, do not translate)
(speaker: Guard-target) After 1
After 2`);
  });

  test('leaves out a section with nothing to list', () => {
    const prompt = translatorUserPrompt({
      characters: [],
      glossary: [],
      previous: [],
      chunk: [{ n: 1, kind: 'narration', speaker: null, source: 'Source 1' }],
      following: [],
    });
    expect(prompt).toBe('# Chunk to translate\n1. [narration] Source 1');
  });

  test('writes before a line only what is found when a model copies it into the text', () => {
    const source = 'Source';
    const chunk = lineKind.options
      .flatMap((kind) => [null, 'Old Guard'].map((speaker) => ({ kind, speaker, source })))
      .map((line, index) => ({ ...line, n: index + 1 }));
    const nothing = { characters: [], glossary: [], previous: [], following: [] };
    const [, ...rows] = translatorUserPrompt({ ...nothing, chunk }).split('\n');
    expect(rows).toHaveLength(chunk.length);
    for (const row of rows) {
      const before = row.slice(0, -source.length);
      // A model copies all of it, or from the kind or the speaker on.
      const starts = [0, before.indexOf('['), before.indexOf('(')].filter((start) => start >= 0);
      for (const copied of starts.map((start) => before.slice(start))) {
        expect(requestMark(source, `${copied}Текст`)).toBe(copied.trim());
      }
    }
  });
});
