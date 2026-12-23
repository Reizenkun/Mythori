import { win32 } from 'node:path';
import type { CrtFolder } from '../types/stage.ts';

// Nine digits at most, so each number is exact.
const VERSION = /^\d{1,9}(?:\.\d{1,9}){1,3}$/;
const TOOLSET_FOLDER = 'msvc';
const PLATFORM_FOLDER = 'x64';

/** The folder of a library found at ...\MSVC\<version>\x64\<libraries>\, or null for another path. */
function crtFolderOf(line: string): CrtFolder | null {
  const folder = win32.dirname(win32.normalize(line));
  const [toolset, version, platform] = folder.split('\\').slice(-4);
  const isInToolset = toolset?.toLowerCase() === TOOLSET_FOLDER && platform === PLATFORM_FOLDER;
  if (!isInToolset || version === undefined || !VERSION.test(version)) {
    return null;
  }
  return { folder, version: version.split('.').map(Number) };
}

function isNewer(left: readonly number[], right: readonly number[]): boolean {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference > 0;
    }
  }
  return false;
}

/**
 * The newest folder of Visual C++ libraries among the paths vswhere found, one on a line; null
 * when no line is such a path. Of two equal versions the first stays.
 */
export function newestCrtFolder(vswhereLines: readonly string[]): CrtFolder | null {
  let newest: CrtFolder | null = null;
  for (const line of vswhereLines) {
    const found = crtFolderOf(line.trim());
    if (found === null) {
      continue;
    }
    if (newest === null || isNewer(found.version, newest.version)) {
      newest = found;
    }
  }
  return newest;
}
