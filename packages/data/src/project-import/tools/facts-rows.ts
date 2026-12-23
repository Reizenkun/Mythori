import type { FactsBundle } from '@mythori/shared/types/project/facts-bundle.ts';
import type { NewFacts } from '../../facts/index.ts';
import { importedId } from './imported-id.ts';

/** The facts of a checked bundle, each with the id its old key gives in the workspace. */
export function factsRows(
  workspaceId: string,
  bundle: FactsBundle,
): Omit<NewFacts, 'projectId' | 'language'> {
  const idOf = (kind: string, oldKey: string) => importedId(workspaceId, bundle.mark, kind, oldKey);
  const characterId = (key: string) => idOf('character', key);
  return {
    characters: bundle.characters.map(({ key, byHuman, ...character }) => ({
      ...character,
      id: characterId(key),
      humanFields: byHuman,
    })),
    terms: bundle.terms.map(({ key, isByHuman, ...term }) => ({
      ...term,
      id: idOf('term', key),
      // The file marks a term whole: what a human has not filled in is his word too.
      humanFields: isByHuman ? ['termKind', 'target', 'forbidden', 'note'] : [],
    })),
    addresses: bundle.addresses.map(({ key, voice, isByHuman, ...address }) => ({
      ...address,
      id: idOf('address', key),
      voice:
        'characterKey' in voice ? { speakerId: characterId(voice.characterKey) } : { ...voice },
      humanFields: isByHuman ? ['form'] : [],
    })),
  };
}
