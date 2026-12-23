import type { FactsBundle } from '@mythori/shared/types/project/facts-bundle.ts';
import { LANGUAGE } from './small-bundle.ts';

/**
 * Facts of the project of the small bundle: three characters, three terms, and the forms of
 * address of a character and of the narration, each of them set by a human, by a model or by both.
 */
export function smallFacts(mark: string): FactsBundle {
  return {
    format: 1,
    mark,
    language: LANGUAGE,
    characters: [
      {
        key: '등대지기',
        sourceName: '등대지기',
        aliases: ['아저씨', '김 씨'],
        gender: null,
        description: 'Vive no farol.',
        name: 'Faroleiro',
        manner: 'Frases curtas.',
        note: null,
        // The name is a human's, the manner a model's, and the gender is one he left empty.
        byHuman: ['gender', 'name'],
      },
      {
        key: 'Аня',
        sourceName: 'Аня',
        aliases: [],
        gender: 'female',
        description: null,
        name: 'Ânia',
        manner: null,
        note: 'Filha do capitão.',
        byHuman: [],
      },
      {
        key: '船長',
        sourceName: '船長',
        aliases: [],
        gender: 'not_shown',
        description: 'Comanda o navio.',
        name: null,
        manner: null,
        note: null,
        byHuman: ['gender', 'description', 'note'],
      },
    ],
    terms: [
      {
        key: '1',
        source: '港',
        termKind: 'place',
        target: 'porto',
        forbidden: ['cais', 'doca'],
        note: 'onde ficam os navios',
        isByHuman: false,
      },
      {
        key: '2',
        source: '港',
        termKind: null,
        target: null,
        forbidden: [],
        note: 'nunca «cais»',
        isByHuman: true,
      },
      {
        key: '3',
        source: 'lighthouse',
        termKind: 'other',
        target: 'farol',
        forbidden: [],
        note: null,
        isByHuman: true,
      },
    ],
    addresses: [
      {
        key: '등대지기',
        voice: { characterKey: '등대지기' },
        form: 'você',
        quote: '船が着いたよ！',
        isByHuman: true,
      },
      {
        key: 'kind:narration',
        voice: { lineKind: 'narration' },
        form: 'tu',
        quote: null,
        isByHuman: false,
      },
    ],
  };
}

/** What the small facts count, however many projects have them. */
export const FACTS_COUNTS = {
  characters: 3,
  terms: 3,
  addresses: 2,
  humanCharacters: 2,
  humanTerms: 2,
  humanAddresses: 1,
};

/** The small facts after a change of the test's own. */
export function changed(mark: string, change: (bundle: FactsBundle) => void): FactsBundle {
  const bundle = smallFacts(mark);
  change(bundle);
  return bundle;
}

/** A copy of the first item of the list with other values. */
export function firstWith<Item>(list: readonly Item[], values: Partial<Item>): Item {
  const [first] = list;
  if (first === undefined) {
    throw new Error('the list is empty');
  }
  return { ...first, ...values };
}
