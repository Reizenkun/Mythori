import path from 'node:path';
import type { PathFlavor } from '../types/data-folder.ts';

const PARENT_NAME = '..';

/** Whether a folder is the parent itself or lies inside it, read from the two paths alone. */
export function isSameOrInside(folder: string, parent: string, flavor: PathFlavor): boolean {
  const paths = path[flavor];
  const way = paths.relative(withCaseOf(parent, flavor), withCaseOf(folder, flavor));
  if (way === '') {
    return true;
  }
  const isOutsideParent = way === PARENT_NAME || way.startsWith(`${PARENT_NAME}${paths.sep}`);
  // A folder on another drive of Windows comes back as its whole path.
  const isElsewhere = paths.isAbsolute(way);
  return !isOutsideParent && !isElsewhere;
}

// Windows tells names apart without their letter case.
function withCaseOf(text: string, flavor: PathFlavor): string {
  if (flavor === 'win32') {
    return text.toLowerCase();
  }
  return text;
}
