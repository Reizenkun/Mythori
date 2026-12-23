import type { FactsBundle } from '@mythori/shared/types/project/facts-bundle.ts';
import type { FactsView } from '../../facts/index.ts';
import type { FactsCounts } from '../types/import.ts';

/** What the facts made of the bundle have to count. */
export function countsOfBundle({ characters, terms, addresses }: FactsBundle): FactsCounts {
  return {
    characters: characters.length,
    terms: terms.length,
    addresses: addresses.length,
    humanCharacters: characters.filter(({ byHuman }) => byHuman.length > 0).length,
    humanTerms: terms.filter(({ isByHuman }) => isByHuman).length,
    humanAddresses: addresses.filter(({ isByHuman }) => isByHuman).length,
  };
}

/** What the facts of a project count, as they are read for whoever is shown them. */
export function countsOfFacts({ characters, terms, addresses }: FactsView): FactsCounts {
  return {
    characters: characters.length,
    terms: terms.length,
    addresses: addresses.length,
    humanCharacters: withHumanField(characters),
    humanTerms: withHumanField(terms),
    humanAddresses: withHumanField(addresses),
  };
}

function withHumanField(facts: readonly { humanFields: readonly string[] }[]): number {
  return facts.filter(({ humanFields }) => humanFields.length > 0).length;
}
