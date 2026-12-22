import { describe, expect, test, vi } from 'vitest';
import {
  componentFaults,
  diagnosticFaults,
  fileFaults,
  folderFaults,
  LANGUAGES,
  pluralFaults,
  statusFaults,
  translationFaults,
} from '../../../../scripts/check-translations.ts';

// Above the limits of the tool's two runs together, so that a hung run is reported by the script.
const TWO_TOOL_RUNS_MS = 250_000;

test(
  'every text of the interface is translated into every language',
  () => {
    const { faults, texts } = translationFaults();

    expect(faults).toEqual([]);
    expect(texts).toBeGreaterThan(0);
  },
  TWO_TOOL_RUNS_MS,
);

describe('pluralFaults', () => {
  test.each([
    {
      name: 'Russian with one and other',
      language: 'ru',
      text: '{n, plural, one {# день} other {# дня}}',
      faults: ['{n} lacks the cardinal forms few, many of ru'],
    },
    {
      name: 'Russian with all four forms',
      language: 'ru',
      text: '{n, plural, one {# день} few {# дня} many {# дней} other {# дня}}',
      faults: [],
    },
    {
      name: 'English with other alone',
      language: 'en',
      text: '{n, plural, other {# days}}',
      faults: ['{n} lacks the cardinal forms one of en'],
    },
    {
      name: 'an exact number in place of one',
      language: 'en',
      text: '{n, plural, =1 {a day} other {# days}}',
      faults: ['{n} lacks the cardinal forms one of en'],
    },
    {
      name: 'Korean with other alone',
      language: 'ko',
      text: '{n, plural, other {#일}}',
      faults: [],
    },
    {
      name: 'Chinese with other alone',
      language: 'zh-Hans',
      text: '{n, plural, other {# 天}}',
      faults: [],
    },
    {
      name: 'an English order with one and other',
      language: 'en',
      text: '{n, selectordinal, one {#st} other {#th}}',
      faults: ['{n} lacks the ordinal forms two, few of en'],
    },
    {
      name: 'a Russian order with other alone',
      language: 'ru',
      text: '{n, selectordinal, other {#-й}}',
      faults: [],
    },
    {
      name: 'a plural inside a choice',
      language: 'en',
      text: '{kind, select, day {{n, plural, other {# days}}} other {none}}',
      faults: ['{n} lacks the cardinal forms one of en'],
    },
    {
      name: 'a plural inside a form of another one',
      language: 'en',
      text: '{n, plural, one {a day} other {{m, plural, other {# hours}}}}',
      faults: ['{m} lacks the cardinal forms one of en'],
    },
    { name: 'a text without values', language: 'ru', text: 'Язык интерфейса', faults: [] },
    { name: 'a plain value', language: 'ru', text: 'Файл {name}', faults: [] },
    {
      name: 'a number and a date',
      language: 'ru',
      text: '{n, number} и {day, date, short}',
      faults: [],
    },
    // The tool's own check reports it.
    { name: 'a brace that never closes', language: 'ru', text: 'Файл {name', faults: [] },
  ])('$name', ({ language, text, faults }) => {
    expect(pluralFaults(language, text)).toEqual(faults);
  });
});

describe('fileFaults', () => {
  const LACKING = '{n, plural, other {# дня}}';

  test('reads a translation and the translations of a text with contexts', () => {
    const file = JSON.stringify({
      'src/a.svelte': { Whole: 'Целое', Days: LACKING },
      'src/b.ts': { Open: { verb: 'Открыть', count: LACKING } },
    });

    expect(fileFaults('ru', file)).toEqual([
      'locales/ru.json, src/a.svelte, "Days": {n} lacks the cardinal forms one, few, many of ru',
      'locales/ru.json, src/b.ts, "Open", "count": {n} lacks the cardinal forms one, few, many of ru',
    ]);
  });

  test('a file that is not JSON is one fault that names the file', () => {
    expect(fileFaults('ko', '{ "a": ')).toEqual([
      expect.stringMatching(/^locales\/ko\.json is not JSON: ./),
    ]);
  });
});

// A place as the tool's status gives it, without the fields the check does not read.
function placeOf(fileId: string, line: number, offset: number) {
  return { fileId, range: { start: { line, offset } } };
}

describe('statusFaults', () => {
  const FILE = 'src/lib/components/language-select.svelte';
  const COMPLETE = {
    sourceLocale: 'en',
    locales: ['en', 'ko', 'ru', 'zh-Hans'],
    totalMessages: 1,
    messages: [{ source: 'Interface language', locations: [placeOf(FILE, 27, 716)] }],
    missing: [] as object[],
  };

  test.each([
    { name: 'the four languages', change: {}, faults: [] },
    {
      name: 'the four languages in another order',
      change: { locales: ['zh-Hans', 'ru', 'en', 'ko'] },
      faults: [],
    },
    {
      name: 'a language without its file',
      change: { locales: ['en', 'ru', 'zh-Hans'] },
      faults: ['the languages are en, ru, zh-Hans, not en, ko, ru, zh-Hans'],
    },
    {
      name: 'a fifth language',
      change: { locales: ['en', 'fr', 'ko', 'ru', 'zh-Hans'] },
      faults: ['the languages are en, fr, ko, ru, zh-Hans, not en, ko, ru, zh-Hans'],
    },
    {
      name: 'no text at all',
      change: { totalMessages: 0, messages: [] },
      faults: ['the tool found no text in the code'],
    },
    {
      name: 'texts without a translation',
      change: {
        missing: [
          { locale: 'ko', fileId: FILE, source: 'Interface language' },
          { locale: 'ru', fileId: 'src/b.ts', source: 'Open', context: 'verb' },
        ],
      },
      faults: [
        `ko has no translation of "Interface language" (${FILE})`,
        'ru has no translation of "Open" in the context "verb" (src/b.ts)',
      ],
    },
  ])('$name', ({ change, faults }) => {
    expect(statusFaults(JSON.stringify({ ...COMPLETE, ...change }))).toEqual(faults);
  });

  test.each([
    { name: 'an answer that is not JSON', text: `Unknown flag${'!'.repeat(400)}` },
    { name: 'JSON of another shape', text: JSON.stringify({ languages: 'x'.repeat(400) }) },
    {
      name: 'a text without its places',
      text: JSON.stringify({ ...COMPLETE, messages: [{ source: 'x'.repeat(400) }] }),
    },
    {
      name: 'a text with no place in the code',
      text: JSON.stringify({ ...COMPLETE, messages: [{ source: 'x'.repeat(400), locations: [] }] }),
    },
  ])('$name is shown by its first 300 characters', ({ text }) => {
    expect(statusFaults(text)).toEqual([`the tool's status cannot be read: ${text.slice(0, 300)}`]);
  });
});

describe('componentFaults', () => {
  const FIRST = 'src/lib/components/first.svelte';
  const SECOND = 'src/lib/components/second.svelte';
  const CLEAN = 'src/lib/components/clean.svelte';
  const READ_ONCE = "<script>\n  const ONE = t('A');\n  const two = $derived(t('A'));\n</script>\n";
  const IN_MARKUP = "<p>{t('B')}</p>\n";
  const FIRST_CALL = placeOf(FIRST, 2, READ_ONCE.indexOf("'A'"));
  const SECOND_CALL = placeOf(FIRST, 3, READ_ONCE.lastIndexOf("'A'"));

  function statusOf(places: object[][]): string {
    return JSON.stringify({
      locales: LANGUAGES,
      totalMessages: places.length,
      messages: places.map((locations, index) => ({ source: `Text ${index}`, locations })),
      missing: [],
    });
  }

  function readerOf(sources: Record<string, string>) {
    return vi.fn((fileId: string): string => {
      const source = sources[fileId];
      if (source === undefined) {
        throw new Error('no such file');
      }
      return source;
    });
  }

  function readOnce(fileId: string): string {
    return `${fileId}:2 reads its text once, so it keeps its language after a switch`;
  }

  test('reads each component once and no other file', () => {
    const read = readerOf({ [FIRST]: READ_ONCE, [CLEAN]: IN_MARKUP });
    const status = statusOf([
      [FIRST_CALL, SECOND_CALL],
      [
        placeOf(CLEAN, 1, IN_MARKUP.indexOf("'B'")),
        placeOf('src/lib/tools/state.svelte.ts', 1, 0),
        placeOf('src/lib/tools/text.ts', 1, 0),
      ],
    ]);

    expect(componentFaults(status, read)).toEqual([readOnce(FIRST)]);
    expect(read.mock.calls).toEqual([[FIRST], [CLEAN]]);
  });

  test('names the faults of every component', () => {
    const read = readerOf({ [FIRST]: READ_ONCE, [SECOND]: READ_ONCE });
    const status = statusOf([[FIRST_CALL], [{ ...FIRST_CALL, fileId: SECOND }]]);

    expect(componentFaults(status, read)).toEqual([readOnce(FIRST), readOnce(SECOND)]);
  });

  test('a component that cannot be read is named, and the others are still checked', () => {
    const read = readerOf({ [SECOND]: READ_ONCE });
    const status = statusOf([[FIRST_CALL, { ...FIRST_CALL, fileId: SECOND }]]);

    expect(componentFaults(status, read)).toEqual([
      `${FIRST} cannot be read: no such file`,
      readOnce(SECOND),
    ]);
  });

  test('a status that cannot be read adds nothing: statusFaults names it', () => {
    expect(componentFaults('Unknown flag', readerOf({}))).toEqual([]);
  });
});

describe('folderFaults', () => {
  const FILES = ['ko.json', 'ru.json', 'zh-Hans.json'];

  test.each([
    { name: 'the files of the three languages', names: FILES, stray: [] },
    {
      name: 'a code with an underscore',
      names: [...FILES, 'zh_Hans.json'],
      stray: ['zh_Hans.json'],
    },
    { name: 'a code in capital letters', names: ['ko.json', 'RU.json'], stray: ['RU.json'] },
    { name: 'the source language', names: ['en.json', ...FILES], stray: ['en.json'] },
    // The check of each file names the ones that are missing.
    { name: 'an empty folder', names: [], stray: [] },
  ])('$name', ({ names, stray }) => {
    expect(folderFaults(names)).toEqual(
      stray.map(
        (file) =>
          `locales/${file} is not the file of a language: the folder holds ko.json, ru.json, zh-Hans.json only`,
      ),
    );
  });
});

// What the tool printed for a tree broken on purpose.
const CLEAN = `
  Translation check
  ✔ All 8 translations present, no diagnostics.
`;
const STALE_ENTRY = `
  Translation check
  ✗ 1 warning

    locales/ko.json
      YAP0053 No \`t()\` call in src/lib/components/language-select.svelte uses the source "Old text".
        Remove the entry, or restore the \`t()\` call that used it.
`;
const MODULE_SCOPE = `
  Translation check
  ✗ 1 warning

    src/lib/tools/trial.ts
      YAP0055 \`t()\` runs at module scope, so it evaluates once when the module loads and its result never updates.
        Call \`t()\` inside the component or function where the text is used.
`;
const WRONG_PLACEHOLDERS = `
  Translation check
  ✗ 2 errors

    locales/ko.json
      YAP0011 Placeholder \`{end}\` is in the source but missing from the translation.
        Include \`{end}\` in the translation.
      YAP0012 Placeholder \`{day}\` is in the translation but missing from the source.
        Remove \`{day}\` from the translation or add it to the source.
`;
const BROKEN_CONFIG = `
  ✗ Failed to load yapyak config from yapyak.config.ts: broken config
`;

describe('diagnosticFaults', () => {
  test('a clean run has no fault', () => {
    expect(diagnosticFaults({ exitCode: 0, output: CLEAN, failure: null })).toEqual([]);
  });

  test.each([
    { name: 'a stale entry, exit 0', exitCode: 0, output: STALE_ENTRY, codes: ' and YAP0053' },
    {
      name: 'a text read at module scope, exit 0',
      exitCode: 0,
      output: MODULE_SCOPE,
      codes: ' and YAP0055',
    },
    {
      name: 'wrong placeholders, exit 1',
      exitCode: 1,
      output: WRONG_PLACEHOLDERS,
      codes: ' and YAP0011, YAP0012',
    },
    { name: 'exit 1 without a code', exitCode: 1, output: BROKEN_CONFIG, codes: '' },
    {
      name: 'a code after the clean text, as on the error stream',
      exitCode: 0,
      output: `${CLEAN}YAP0061 a warning\n`,
      codes: ' and YAP0061',
    },
    { name: 'a run ended by a signal', exitCode: null, output: '', codes: '' },
  ])('$name is a fault with the output', ({ exitCode, output, codes }) => {
    expect(diagnosticFaults({ exitCode, output, failure: null })).toEqual([
      `the tool's check ended with code ${exitCode}${codes}:\n${output.trim()}`,
    ]);
  });

  test.each([
    'yapyak check did not end within 120 s',
    'yapyak check did not run: spawnSync node ENOENT',
  ])('a run that gave no answer is reported by its reason: %s', (failure) => {
    expect(diagnosticFaults({ exitCode: null, output: '', failure })).toEqual([failure]);
  });
});

test('the languages are sorted, as the tool gives them', () => {
  expect(LANGUAGES).toEqual([...LANGUAGES].sort());
});
