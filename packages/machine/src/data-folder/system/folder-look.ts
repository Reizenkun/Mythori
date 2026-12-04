import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { causeOf } from '../tools/cause.ts';
import type { ExistingAncestor, FolderLook } from '../types/data-folder.ts';

// A name on the way that does not stand, or a file where a folder should be.
const MISSING_CODES = new Set(['ENOENT', 'ENOTDIR']);

type Look =
  | { kind: 'stands'; real: string }
  | { kind: 'missing' }
  | { kind: 'unread'; cause: string };

// fs/promises' realpath is the system's own, as fs.realpath.native: it resolves junctions,
// letter case and short names too.
async function lookAt(place: string): Promise<Look> {
  try {
    return { kind: 'stands', real: await realpath(place) };
  } catch (error) {
    const cause = causeOf(error);
    if (MISSING_CODES.has(cause)) {
      return { kind: 'missing' };
    }
    return { kind: 'unread', cause };
  }
}

async function foundAt(real: string, rest: string[]): Promise<ExistingAncestor> {
  try {
    const stats = await stat(real);
    return { kind: 'found', real, rest, isFolder: stats.isDirectory() };
  } catch (error) {
    return { kind: 'unread', cause: causeOf(error) };
  }
}

/** Whether a folder stands at a path, links followed; a look that fails otherwise keeps its code. */
export async function lookAtFolder(place: string): Promise<FolderLook> {
  try {
    const stats = await stat(place);
    return stats.isDirectory() ? { kind: 'folder' } : { kind: 'absent' };
  } catch (error) {
    const cause = causeOf(error);
    if (MISSING_CODES.has(cause)) {
      return { kind: 'absent' };
    }
    return { kind: 'unread', cause };
  }
}

/** The deepest point of a full path that stands, walking up from the path itself. */
export async function existingAncestor(folder: string): Promise<ExistingAncestor> {
  const rest: string[] = [];
  let current = folder;
  while (true) {
    const look = await lookAt(current);
    if (look.kind === 'unread') {
      return look;
    }
    if (look.kind === 'stands') {
      return foundAt(look.real, rest);
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return { kind: 'none' };
    }
    rest.unshift(path.basename(current));
    current = parent;
  }
}
