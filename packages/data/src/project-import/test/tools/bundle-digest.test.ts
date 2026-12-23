import type { FactsBundle } from '@mythori/shared/types/project/facts-bundle.ts';
import type { LinesBundle } from '@mythori/shared/types/project-bundle.ts';
import { describe, expect, test } from 'vitest';
import { bundleDigest } from '../../tools/bundle-digest.ts';

const BUNDLE: LinesBundle = {
  format: 1,
  mark: 'earlier/7',
  project: {
    name: 'Маяк',
    kind: 'game_extraction',
    sourceLanguage: 'ja',
    targetLanguage: 'pt-BR',
    notesLanguage: 'ko',
    createdAt: 1_760_000_000_000,
  },
  places: [{ name: 'message', origin: 'line_kind', window: null }],
  scenes: [{ key: 'harbour', file: null, title: '港の朝', givenTitle: null }],
  edges: [],
  entrySceneKey: 'harbour',
  lines: [
    {
      key: 'one:1',
      sceneKey: 'harbour',
      file: null,
      locator: 'one:1',
      kind: 'dialogue',
      place: 'message',
      speaker: '등대지기',
      speakerDisplay: null,
      source: '船が着いた！',
      tokens: [],
      voice: null,
      label: null,
      commandSignature: '',
      canJoinNext: false,
      barrierAfter: null,
      canBlank: false,
      maxBytes: null,
      notTranslatedReason: null,
      translation: 'O navio "chegou" 🚢',
    },
  ],
  versions: [],
};

const FACTS: FactsBundle = {
  format: 1,
  mark: 'earlier/7',
  language: 'pt-BR',
  characters: [],
  terms: [
    {
      key: '12',
      source: '港',
      termKind: 'place',
      target: 'porto "velho" 🚢',
      forbidden: ['cais'],
      note: null,
      isByHuman: true,
    },
  ],
  addresses: [
    { key: 'k', voice: { lineKind: 'narration' }, form: 'você', quote: null, isByHuman: false },
  ],
};

/** The same value with the keys of every object in the reverse of their order. */
function withKeysTurned(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withKeysTurned);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const fields = Object.entries(value).reverse();
  return Object.fromEntries(fields.map(([name, field]) => [name, withKeysTurned(field)]));
}

describe('bundleDigest', () => {
  // Computed outside the program. The digests of parts already imported stand on it.
  test('stays what it was', () => {
    expect(bundleDigest(BUNDLE)).toBe(
      '977b85c7661eafcdb8a5ac43f42e535a0efd705fb311df10009d49dea2f18a5e',
    );
  });

  test('of a bundle of facts stays what it was', () => {
    expect(bundleDigest(FACTS)).toBe(
      '50f87dbd1ca3e018e58b057e828baff3d245b2327209dff845497ae315178947',
    );
  });

  test('is the same for the same bundle with its keys in another order', () => {
    const turned = withKeysTurned(BUNDLE) as LinesBundle;
    expect(Object.keys(turned)).not.toEqual(Object.keys(BUNDLE));
    expect(Object.keys(turned.lines[0] ?? {})).not.toEqual(Object.keys(BUNDLE.lines[0] ?? {}));
    expect(bundleDigest(turned)).toBe(bundleDigest(BUNDLE));
  });

  test('is another for one changed character', () => {
    const changed = structuredClone(BUNDLE);
    changed.lines = BUNDLE.lines.map((line) => ({ ...line, source: '船が着いた。' }));
    expect(bundleDigest(changed)).not.toBe(bundleDigest(BUNDLE));
  });

  test('is another for the same items in another order', () => {
    const scenes = [...BUNDLE.scenes, { key: 'pier', file: null, title: null, givenTitle: null }];
    const forward = bundleDigest({ ...BUNDLE, scenes });
    const backward = bundleDigest({ ...BUNDLE, scenes: scenes.toReversed() });
    expect(forward).not.toBe(backward);
  });

  test('a field set to undefined counts as one left out', () => {
    const window = {
      kinds: ['dialogue' as const],
      widthPx: null,
      maxLines: null,
      maxCharsPerLine: null,
      autoWrap: true,
      wrapsAtWords: false,
      lineBreak: null,
      pageBreak: null,
      maxBytes: null,
      font: null,
      source: 'settings:12',
    };
    const places = (shown: typeof window) => [
      { name: 'message', origin: 'adapter' as const, window: shown },
    ];
    const without = bundleDigest({ ...BUNDLE, places: places(window) });
    const undefinedField = { ...window, match: undefined };
    expect(bundleDigest({ ...BUNDLE, places: places(undefinedField) })).toBe(without);
  });
});
