import { posix } from 'node:path';
import type { Repository, Violation } from '../types/repository.ts';

const MAX_FILES_PER_FOLDER = 8;

// A folder of data or assets has no code to group, so only a folder of code is counted.
const SOURCE_EXTENSIONS = ['.ts', '.mts', '.cts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.svelte'];

export function checkFilesPerFolder(repository: Repository): Violation[] {
  const violations: Violation[] = [];
  for (const [folder, names] of namesByFolder(repository.paths)) {
    const hasSourceFile = names.some(isSourceFile);
    if (!hasSourceFile) {
      continue;
    }
    const counted = names.filter((name) => !name.startsWith('.'));
    if (counted.length <= MAX_FILES_PER_FOLDER) {
      continue;
    }
    violations.push({
      path: folder,
      message: `A folder holds at most ${MAX_FILES_PER_FOLDER} files: this one holds ${counted.length}. Group them into subfolders by purpose.`,
    });
  }
  return violations;
}

function namesByFolder(paths: readonly string[]): Map<string, string[]> {
  const folders = new Map<string, string[]>();
  for (const path of paths) {
    const folder = posix.dirname(path);
    const names = folders.get(folder) ?? [];
    names.push(posix.basename(path));
    folders.set(folder, names);
  }
  return folders;
}

function isSourceFile(name: string): boolean {
  return SOURCE_EXTENSIONS.some((extension) => name.endsWith(extension));
}
