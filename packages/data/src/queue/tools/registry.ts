import type { JobKind, KindRegistry } from '../types/kinds.ts';

/**
 * The registry of the kinds given, with their names in the order given. A kind with a blank name,
 * or a name two kinds share, is refused with a TypeError: a job of that kind could not be told
 * which work is its.
 */
export function createRegistry(kinds: readonly JobKind[]): KindRegistry {
  const byName = new Map<string, JobKind>();
  for (const kind of kinds) {
    if (kind.name.trim() === '') {
      throw new TypeError('a job kind needs a name that is not blank');
    }
    if (byName.has(kind.name)) {
      throw new TypeError(`two job kinds are named "${kind.name}"`);
    }
    byName.set(kind.name, kind);
  }
  return {
    kind: (name) => byName.get(name),
    names: () => [...byName.keys()],
  };
}
