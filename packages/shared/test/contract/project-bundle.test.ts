import { describe, expect, test } from 'vitest';
import {
  BUNDLE_EDGES_LIMIT,
  BUNDLE_LINE_TOKENS_LIMIT,
  BUNDLE_LINES_LIMIT,
  BUNDLE_PLACES_LIMIT,
  BUNDLE_SCENES_LIMIT,
  BUNDLE_TEXT_MAX_CHARACTERS,
  BUNDLE_VERSIONS_LIMIT,
  linesBundle,
} from '../../src/contract/project-bundle.ts';
import { lineKind } from '../../src/schemas/project/normalized.ts';
import { KEY_MAX_CHARACTERS } from '../../src/schemas/project/projects.ts';
import type { LinesBundle } from '../../src/types/project-bundle.ts';

type Path = ReadonlyArray<string | number>;
type Holder = Record<string | number, unknown>;

const NULL_CHARACTER = '\u0000';
const LONE_SURROGATE = '\uD83D';
const LAST_MOMENT = 8_640_000_000_000_000;
const LARGEST_COLUMN_INTEGER = 2_147_483_647;

// Parsing a list as long as its limit is the work itself, and a busy machine slows it down.
const LONGEST_LIST_TEST_MS = 60_000;

/** One of everything, and no field empty that such an item may fill. */
const FULL: LinesBundle = {
  format: 1,
  mark: 'earlier/7',
  project: {
    name: 'Lantern Bay',
    kind: 'game_extraction',
    sourceLanguage: 'ja',
    targetLanguage: 'pt-BR',
    notesLanguage: 'ko',
    createdAt: 1_760_000_000_000,
  },
  places: [
    {
      name: 'message',
      origin: 'adapter',
      window: {
        kinds: ['dialogue', 'narration'],
        match: '^story/',
        widthPx: 640,
        maxLines: 3,
        maxCharsPerLine: 40,
        autoWrap: false,
        fit: 'wraps',
        wrapsAtWords: true,
        lineBreak: '[r]',
        pageBreak: '[p]',
        maxBytes: 255,
        font: {
          file: 'fonts/body.ttf',
          gameFont: false,
          family: 'Body',
          charset: 128,
          sizePx: 24,
          tracking: 0,
        },
        source: 'settings:12',
      },
    },
  ],
  scenes: [{ key: 'harbour', file: 'story/one.txt', title: '港の朝', givenTitle: 'Утро в порту' }],
  edges: [
    {
      key: '7',
      from: 'harbour',
      to: 'harbour',
      kind: 'choice',
      confidence: null,
      viaLineKey: 'one:1',
      condition: 'visited = 0',
      origin: 'human',
      answer: 'confirmed',
    },
  ],
  entrySceneKey: 'harbour',
  lines: [
    {
      key: 'one:1',
      sceneKey: 'harbour',
      file: 'story/one.txt',
      locator: 'story/one.txt:1',
      kind: 'dialogue',
      place: 'message',
      speaker: '등대지기',
      speakerDisplay: '？？？',
      source: '船が着いたよ、{name}！',
      tokens: ['{name}'],
      voice: 'v001',
      label: 'greeting',
      commandSignature: 'say',
      canJoinNext: false,
      barrierAfter: 'voice',
      canBlank: true,
      maxBytes: 120,
      notTranslatedReason: 'key',
      translation: 'O navio chegou, {name}! 🚢',
    },
  ],
  versions: [
    {
      key: '41',
      lineKey: 'one:1',
      text: 'O navio chegou, {name}! 🚢',
      changedBy: 'on_human_word',
      modelId: 'vendor/model-1',
      reason: 'المراجعة',
      isByCurrentOriginal: true,
      createdAt: 1_760_000_001_000,
    },
  ],
};

const SMALLEST: LinesBundle = {
  ...FULL,
  places: [],
  scenes: [],
  edges: [],
  entrySceneKey: null,
  lines: [],
  versions: [],
};

/** The objects of a bundle whose every field must be there. */
const WHOLE_OBJECTS: Path[] = [
  [],
  ['project'],
  ['places', 0],
  ['scenes', 0],
  ['edges', 0],
  ['lines', 0],
  ['versions', 0],
];

const NULLABLE_FIELDS: Path[] = [
  ['places', 0, 'window'],
  ['places', 0, 'window', 'font'],
  ['scenes', 0, 'file'],
  ['scenes', 0, 'title'],
  ['scenes', 0, 'givenTitle'],
  ['edges', 0, 'viaLineKey'],
  ['edges', 0, 'condition'],
  ['entrySceneKey'],
  ['lines', 0, 'file'],
  ['lines', 0, 'speaker'],
  ['lines', 0, 'speakerDisplay'],
  ['lines', 0, 'voice'],
  ['lines', 0, 'label'],
  ['lines', 0, 'barrierAfter'],
  ['lines', 0, 'maxBytes'],
  ['lines', 0, 'notTranslatedReason'],
  ['lines', 0, 'translation'],
  ['versions', 0, 'text'],
  ['versions', 0, 'modelId'],
  ['versions', 0, 'reason'],
  ['versions', 0, 'isByCurrentOriginal'],
];

/** The texts that stand in an index. */
const KEYS: Path[] = [
  ['mark'],
  ['places', 0, 'name'],
  ['scenes', 0, 'key'],
  ['edges', 0, 'key'],
  ['edges', 0, 'from'],
  ['edges', 0, 'to'],
  ['edges', 0, 'viaLineKey'],
  ['entrySceneKey'],
  ['lines', 0, 'key'],
  ['lines', 0, 'sceneKey'],
  ['lines', 0, 'place'],
  ['lines', 0, 'speaker'],
  ['versions', 0, 'key'],
  ['versions', 0, 'lineKey'],
];

const LONG_TEXTS: Path[] = [
  ['project', 'name'],
  ['scenes', 0, 'file'],
  ['scenes', 0, 'title'],
  ['scenes', 0, 'givenTitle'],
  ['edges', 0, 'condition'],
  ['lines', 0, 'file'],
  ['lines', 0, 'locator'],
  ['lines', 0, 'speakerDisplay'],
  ['lines', 0, 'source'],
  ['lines', 0, 'tokens', 0],
  ['lines', 0, 'voice'],
  ['lines', 0, 'label'],
  ['lines', 0, 'notTranslatedReason'],
  ['lines', 0, 'translation'],
  ['versions', 0, 'text'],
  ['versions', 0, 'modelId'],
  ['versions', 0, 'reason'],
];

/** The texts where an empty one is a value of its own, or is the adapter's to judge. */
const TEXTS_THAT_MAY_BE_EMPTY: Path[] = [
  ['lines', 0, 'commandSignature'],
  ['places', 0, 'window', 'lineBreak'],
  ['places', 0, 'window', 'font', 'family'],
];

const named = (path: Path) => [path.join('.') || 'the bundle', path] as const;

function holderAt(value: unknown, path: Path): Holder {
  let holder = value as Holder;
  for (const step of path) {
    holder = holder[step] as Holder;
  }
  return holder;
}

/** The full bundle with the value at one path put in place of its own. */
function fullWith(path: Path, value: unknown): unknown {
  const bundle = structuredClone(FULL);
  const name = path.at(-1) ?? '';
  holderAt(bundle, path.slice(0, -1))[name] = value;
  return bundle;
}

function fullWithout(path: Path, field: string): unknown {
  const bundle = structuredClone(FULL);
  delete holderAt(bundle, path)[field];
  return bundle;
}

/** The paths of all texts inside a value. */
function textPaths(value: unknown, path: Path = []): Path[] {
  if (typeof value === 'string') {
    return [path];
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  const steps = Array.isArray(value) ? [...value.keys()] : Object.keys(value);
  return steps.flatMap((step) => textPaths((value as Holder)[step], [...path, step]));
}

function refusedAt(bundle: unknown): string[] {
  const issues = linesBundle.safeParse(bundle).error?.issues ?? [];
  return [...new Set(issues.map((issue) => issue.path.join('.')))];
}

const missingFields = WHOLE_OBJECTS.flatMap((path) =>
  Object.keys(holderAt(FULL, path)).map(
    (field) => [[...path, field].join('.'), path, field] as const,
  ),
);

describe('linesBundle', () => {
  test('takes the smallest bundle and one that holds everything, and changes neither', () => {
    expect(linesBundle.parse(SMALLEST)).toEqual(SMALLEST);
    expect(linesBundle.parse(FULL)).toEqual(FULL);
  });

  test.each(NULLABLE_FIELDS.map(named))('takes null at %s', (_, path) => {
    const bundle = fullWith(path, null);
    expect(linesBundle.parse(bundle)).toEqual(bundle);
  });

  test.each(missingFields)('refuses a bundle without %s', (field, path, name) => {
    expect(refusedAt(fullWithout(path, name))).toEqual([field]);
  });

  test.each(
    [...WHOLE_OBJECTS, ['places', 0, 'window'], ['places', 0, 'window', 'font']].map(named),
  )('refuses a field it does not know in %s', (_, path) => {
    expect(refusedAt(fullWith([...path, 'extra'], 1))).toEqual([path.join('.')]);
  });

  test.each(textPaths(FULL).map(named))('refuses a null character at %s', (at, path) => {
    expect(refusedAt(fullWith(path, NULL_CHARACTER))).toEqual([at]);
  });

  test.each([
    ['another format', ['format'], 2],
    ['a lone half of a surrogate pair in a line', ['lines', 0, 'source'], LONE_SURROGATE],
    ['a lone half of a pair in a window', ['places', 0, 'window', 'lineBreak'], LONE_SURROGATE],
    ['a project whose name is blank', ['project', 'name'], ' \u3000\t'],
    ['a language that is no tag', ['project', 'targetLanguage'], 'pt_BR'],
    ['a moment that is not whole', ['versions', 0, 'createdAt'], 1.5],
    ['a moment before 1970', ['project', 'createdAt'], -1],
    ['a moment no date can hold', ['versions', 0, 'createdAt'], LAST_MOMENT + 1],
    ['a limit of no bytes', ['lines', 0, 'maxBytes'], 0],
    ['more bytes than a column holds', ['lines', 0, 'maxBytes'], LARGEST_COLUMN_INTEGER + 1],
    ['a way between scenes of an unknown origin', ['edges', 0, 'origin'], 'model'],
    ['an answer about a step that is none of the three', ['edges', 0, 'answer'], 'inferred'],
  ] as const)('refuses %s', (_, path, value) => {
    expect(linesBundle.safeParse(fullWith(path, value)).success).toBe(false);
  });

  test('takes the last moment a date can hold, and the most bytes a column does', () => {
    expect(new Date(LAST_MOMENT).getTime()).toBe(LAST_MOMENT);
    expect(refusedAt(fullWith(['versions', 0, 'createdAt'], LAST_MOMENT))).toEqual([]);
    expect(refusedAt(fullWith(['lines', 0, 'maxBytes'], LARGEST_COLUMN_INTEGER))).toEqual([]);
  });

  test("gives a language's tag back in its canonical form", () => {
    const bundle = linesBundle.parse(fullWith(['project', 'targetLanguage'], 'PT-br'));
    expect(bundle.project.targetLanguage).toBe('pt-BR');
  });
});

describe('a step between two scenes', () => {
  const [step] = FULL.edges;
  const withStep = (fields: object) => fullWith(['edges', 0], { ...step, ...fields });

  test.each([
    ['the adapter is certain of', { origin: 'adapter', confidence: 'certain', answer: null }],
    ['the adapter inferred', { origin: 'adapter', confidence: 'inferred', answer: null }],
    ['a human confirmed', { origin: 'human', confidence: null, answer: 'confirmed' }],
    ['a human rejected', { origin: 'human', confidence: null, answer: 'rejected' }],
    ['a human does not know of', { origin: 'human', confidence: null, answer: 'not_known' }],
  ])('is taken when it is one %s', (_, fields) => {
    const bundle = withStep(fields);
    expect(linesBundle.parse(bundle)).toEqual(bundle);
  });

  test.each([
    [
      'an answer in an adapter row',
      { origin: 'adapter', confidence: 'certain', answer: 'confirmed' },
    ],
    ['an adapter row that says nothing', { origin: 'adapter', confidence: null, answer: null }],
    ['a confidence in a human row', { origin: 'human', confidence: 'certain', answer: 'rejected' }],
    ['a human row without an answer', { origin: 'human', confidence: null, answer: null }],
  ])('is refused with %s', (_, fields) => {
    expect(refusedAt(withStep(fields))).toEqual(['edges.0']);
  });
});

describe('the window of a place', () => {
  // The digest of a bundle would change with every default the adapter's form gets later.
  test('comes back as it was written, with nothing filled in', () => {
    const limits = { kinds: ['choice'], widthPx: null, maxLines: null };
    const font = { file: null, sizePx: 24 };
    const source = 'settings:12';
    for (const window of [
      { ...limits, source },
      { ...limits, font, source },
    ]) {
      const bundle = linesBundle.parse(fullWith(['places', 0, 'window'], window));
      expect(JSON.stringify(bundle.places[0]?.window)).toBe(JSON.stringify(window));
    }
  });

  test.each(['kinds', 'widthPx', 'maxLines', 'source'])('is refused without %s', (field) => {
    const path = ['places', 0, 'window'];
    expect(refusedAt(fullWithout(path, field))).toEqual([[...path, field].join('.')]);
  });

  test('takes as many kinds as lines have and no more', () => {
    const path = ['places', 0, 'window', 'kinds'];
    expect(refusedAt(fullWith(path, lineKind.options))).toEqual([]);
    expect(refusedAt(fullWith(path, [...lineKind.options, 'choice']))).toEqual([path.join('.')]);
  });
});

describe('the bounds of linesBundle', () => {
  test.each(KEYS.map(named))(
    'the key at %s has the limit of a key and is not empty',
    (at, path) => {
      const longest = 'k'.repeat(KEY_MAX_CHARACTERS);
      expect(refusedAt(fullWith(path, longest))).toEqual([]);
      expect(refusedAt(fullWith(path, `${longest}k`))).toEqual([at]);
      expect(refusedAt(fullWith(path, ''))).toEqual([at]);
    },
  );

  test.each(LONG_TEXTS.map(named))('the text at %s has a limit and is not empty', (at, path) => {
    const longest = '字'.repeat(BUNDLE_TEXT_MAX_CHARACTERS);
    expect(refusedAt(fullWith(path, longest))).toEqual([]);
    expect(refusedAt(fullWith(path, `${longest}字`))).toEqual([at]);
    expect(refusedAt(fullWith(path, ''))).toEqual([at]);
  });

  test.each(TEXTS_THAT_MAY_BE_EMPTY.map(named))(
    'the text at %s has a limit and may be empty',
    (at, path) => {
      const longest = '字'.repeat(BUNDLE_TEXT_MAX_CHARACTERS);
      expect(refusedAt(fullWith(path, ''))).toEqual([]);
      expect(refusedAt(fullWith(path, longest))).toEqual([]);
      expect(refusedAt(fullWith(path, `${longest}字`))).toEqual([at]);
    },
  );

  test('the tokens of a line are taken at the limit and refused above it', () => {
    const tokens = Array.from({ length: BUNDLE_LINE_TOKENS_LIMIT }, (_, index) => `{${index}}`);
    expect(refusedAt(fullWith(['lines', 0, 'tokens'], tokens))).toEqual([]);
    expect(refusedAt(fullWith(['lines', 0, 'tokens'], [...tokens, '{}']))).toEqual([
      'lines.0.tokens',
    ]);
  });

  test.each([
    ['places', BUNDLE_PLACES_LIMIT, FULL.places[0]],
    ['scenes', BUNDLE_SCENES_LIMIT, FULL.scenes[0]],
    ['edges', BUNDLE_EDGES_LIMIT, FULL.edges[0]],
    ['lines', BUNDLE_LINES_LIMIT, FULL.lines[0]],
    ['versions', BUNDLE_VERSIONS_LIMIT, FULL.versions[0]],
  ] as const)(
    'the %s are taken at the limit of %i and refused above it',
    { timeout: LONGEST_LIST_TEST_MS },
    (list, limit, item) => {
      const items = Array.from({ length: limit }, () => item);
      expect(refusedAt({ ...SMALLEST, [list]: items })).toEqual([]);
      expect(refusedAt({ ...SMALLEST, [list]: [...items, item] })).toEqual([list]);
    },
  );
});
