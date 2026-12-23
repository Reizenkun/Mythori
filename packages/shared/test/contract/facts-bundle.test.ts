import { describe, expect, test } from 'vitest';
import { BUNDLE_FACTS_LIMIT, factsBundle } from '../../src/contract/facts-bundle.ts';
import { FACT_LIST_LIMIT, FACT_TEXT_MAX_CHARACTERS } from '../../src/schemas/project/facts.ts';
import { KEY_MAX_CHARACTERS } from '../../src/schemas/project/projects.ts';
import type { FactsBundle } from '../../src/types/project/facts-bundle.ts';

type Path = ReadonlyArray<string | number>;
type Holder = Record<string | number, unknown>;

const NULL_CHARACTER = '\u0000';
const LONE_SURROGATE = '\uD83D';

// Parsing a list as long as its limit is the work itself, and a busy machine slows it down.
const LONGEST_LIST_TEST_MS = 60_000;

/** One of everything, and no field empty that such an item may fill. */
const FULL: FactsBundle = {
  format: 1,
  mark: 'earlier/7',
  language: 'pt-BR',
  characters: [
    {
      key: '등대지기',
      sourceName: '등대지기',
      aliases: ['아저씨'],
      gender: 'not_shown',
      description: 'Vive no farol.',
      name: 'Faroleiro',
      manner: 'Frases curtas.',
      note: 'Trata todos por «você».',
      byHuman: ['gender', 'description', 'name', 'manner', 'note'],
    },
  ],
  terms: [
    {
      key: '12',
      source: '港',
      termKind: 'place',
      target: 'porto',
      forbidden: ['cais'],
      note: 'مكان',
      isByHuman: true,
    },
  ],
  addresses: [
    {
      key: '등대지기',
      voice: { characterKey: '등대지기' },
      form: 'você',
      quote: '船が着いたよ！',
      isByHuman: false,
    },
  ],
};

const SMALLEST: FactsBundle = { ...FULL, characters: [], terms: [], addresses: [] };

/** The objects of a bundle whose every field must be there. */
const WHOLE_OBJECTS: Path[] = [[], ['characters', 0], ['terms', 0], ['addresses', 0]];

const NULLABLE_FIELDS: Path[] = [
  ['characters', 0, 'gender'],
  ['characters', 0, 'description'],
  ['characters', 0, 'name'],
  ['characters', 0, 'manner'],
  ['characters', 0, 'note'],
  ['terms', 0, 'termKind'],
  ['terms', 0, 'target'],
  ['terms', 0, 'note'],
  ['addresses', 0, 'quote'],
];

const KEYS: Path[] = [
  ['mark'],
  ['characters', 0, 'key'],
  ['terms', 0, 'key'],
  ['addresses', 0, 'key'],
];

/** The texts that name a character. */
const NAMES: Path[] = [
  ['characters', 0, 'sourceName'],
  ['characters', 0, 'aliases', 0],
  ['characters', 0, 'name'],
];

const TEXTS: Path[] = [
  ['characters', 0, 'description'],
  ['characters', 0, 'manner'],
  ['characters', 0, 'note'],
  ['terms', 0, 'source'],
  ['terms', 0, 'target'],
  ['terms', 0, 'forbidden', 0],
  ['terms', 0, 'note'],
  ['addresses', 0, 'form'],
  ['addresses', 0, 'quote'],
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

function refusedAt(bundle: unknown): string[] {
  const issues = factsBundle.safeParse(bundle).error?.issues ?? [];
  return [...new Set(issues.map((issue) => issue.path.join('.')))];
}

const missingFields = WHOLE_OBJECTS.flatMap((path) =>
  Object.keys(holderAt(FULL, path)).map(
    (field) => [[...path, field].join('.'), path, field] as const,
  ),
);

describe('factsBundle', () => {
  test('takes the smallest bundle and one that holds everything, and changes neither', () => {
    expect(factsBundle.parse(SMALLEST)).toEqual(SMALLEST);
    expect(factsBundle.parse(FULL)).toEqual(FULL);
  });

  test.each(NULLABLE_FIELDS.map(named))('takes null at %s', (_, path) => {
    const bundle = fullWith(path, null);
    expect(factsBundle.parse(bundle)).toEqual(bundle);
  });

  test.each(missingFields)('refuses a bundle without %s', (field, path, name) => {
    expect(refusedAt(fullWithout(path, name))).toEqual([field]);
  });

  test.each(WHOLE_OBJECTS.map(named))('refuses a field it does not know in %s', (_, path) => {
    expect(refusedAt(fullWith([...path, 'extra'], 1))).toEqual([path.join('.')]);
  });

  test.each([
    ...[...KEYS, ...NAMES, ...TEXTS].map(named),
    ...[['language'], ['addresses', 0, 'voice', 'characterKey']].map(named),
  ])('refuses a null character at %s', (_, path) => {
    expect(factsBundle.safeParse(fullWith(path, NULL_CHARACTER)).success).toBe(false);
    expect(factsBundle.safeParse(fullWith(path, `a${NULL_CHARACTER}`)).success).toBe(false);
  });

  test.each<[string, Path, unknown]>([
    ['another format', ['format'], 2],
    ['a lone half of a surrogate pair', ['terms', 0, 'note'], LONE_SURROGATE],
    ['a language that is no tag', ['language'], 'pt_BR'],
    ['a gender that is none of the words', ['characters', 0, 'gender'], 'm'],
    ['a kind of term that is none of the words', ['terms', 0, 'termKind'], 'animal'],
    ['a field of a character no human sets', ['characters', 0, 'byHuman'], ['aliases']],
    ['more fields than a character has', ['characters', 0, 'byHuman'], Array(6).fill('name')],
  ])('refuses %s', (_, path, value) => {
    expect(factsBundle.safeParse(fullWith(path, value)).success).toBe(false);
  });

  test("gives a language's tag back in its canonical form", () => {
    expect(factsBundle.parse(fullWith(['language'], 'PT-br')).language).toBe('pt-BR');
  });
});

describe('the voice of a form of address', () => {
  const VOICE: Path = ['addresses', 0, 'voice'];

  test('is a character, or the lines of one kind that nobody says', () => {
    for (const voice of [{ characterKey: '등대지기' }, { lineKind: 'narration' }]) {
      const bundle = fullWith(VOICE, voice);
      expect(factsBundle.parse(bundle)).toEqual(bundle);
    }
  });

  test.each([
    ['both', { characterKey: '등대지기', lineKind: 'narration' }],
    ['neither', {}],
    ['a kind no line has', { lineKind: 'song' }],
    ['no character', { characterKey: null }],
    ['a field it does not know', { lineKind: 'narration', extra: 1 }],
  ])('is refused with %s', (_, voice) => {
    expect(refusedAt(fullWith(VOICE, voice))[0]).toMatch(/^addresses\.0\.voice/);
  });
});

describe('the bounds of factsBundle', () => {
  test.each([...KEYS, ...NAMES].map(named))(
    '%s has the limit of a key and is not empty',
    (at, path) => {
      const longest = 'k'.repeat(KEY_MAX_CHARACTERS);
      expect(refusedAt(fullWith(path, longest))).toEqual([]);
      expect(refusedAt(fullWith(path, `${longest}k`))).toEqual([at]);
      expect(refusedAt(fullWith(path, ''))).toEqual([at]);
    },
  );

  test.each(TEXTS.map(named))('the text at %s has a limit and is not empty', (at, path) => {
    const longest = '字'.repeat(FACT_TEXT_MAX_CHARACTERS);
    expect(refusedAt(fullWith(path, longest))).toEqual([]);
    expect(refusedAt(fullWith(path, `${longest}字`))).toEqual([at]);
    expect(refusedAt(fullWith(path, ''))).toEqual([at]);
  });

  test.each([...NAMES, ...TEXTS].map(named))('%s is not blank', (at, path) => {
    expect(refusedAt(fullWith(path, ' \u3000\t'))).toEqual([at]);
  });

  test.each<[string, Path]>([
    ['aliases of a character', ['characters', 0, 'aliases']],
    ['forbidden forms of a term', ['terms', 0, 'forbidden']],
  ])('the %s are taken at the limit and refused above it', (_, path) => {
    const most = Array(FACT_LIST_LIMIT).fill('nome');
    expect(refusedAt(fullWith(path, most))).toEqual([]);
    expect(refusedAt(fullWith(path, [...most, 'nome']))).toEqual([path.join('.')]);
  });

  test.each([
    ['characters', FULL.characters[0]],
    ['terms', FULL.terms[0]],
    ['addresses', FULL.addresses[0]],
  ] as const)(
    'the %s are taken at the limit and refused above it',
    { timeout: LONGEST_LIST_TEST_MS },
    (list, item) => {
      const items = Array.from({ length: BUNDLE_FACTS_LIMIT }, () => item);
      expect(refusedAt({ ...SMALLEST, [list]: items })).toEqual([]);
      expect(refusedAt({ ...SMALLEST, [list]: [...items, item] })).toEqual([list]);
    },
  );
});
