import type { Repository } from '../types/repository.ts';

// The name an import gives the package whose folder this is, as its manifest says it.
export function packageName(repository: Repository, folder: string): string {
  const manifestPath = `${folder}/package.json`;
  const manifest = JSON.parse(repository.read(manifestPath)) as { name?: unknown };
  if (typeof manifest.name !== 'string') {
    throw new Error(`${manifestPath} names no package`);
  }
  return manifest.name;
}
