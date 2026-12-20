import path from 'node:path';
import type { FolderForm, PathFlavor } from '../types/data-folder.ts';

/** The rules on paths of the system this program runs on. */
export const SYSTEM_FLAVOR: PathFlavor = process.platform === 'win32' ? 'win32' : 'posix';

// A drive and its separator only: a path relative to a drive's current folder (C:data), one on
// the current drive (\data), a share (\\server\share) and a device path (\\?\C:\) are refused.
const DRIVE_ROOT = /^[A-Za-z]:[\\/]$/;
const POSIX_ROOT = '/';

const NULL_CHARACTER = '\u0000';

// Measured: Node's mkdir on Windows fails on these and on a tab with ENOENT. Windows allows no
// character below the space in a name.
const FORBIDDEN_CHARACTERS = '<>:"|?*';
const SPACE_CODE = 0x20;

// Names Windows keeps for its devices, also with an extension or spaces after them.
const DEVICE_NAME = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;

/** The folder a written path names, by the system's rules on paths, without reading the disk. */
export function folderForm(text: string, flavor: PathFlavor): FolderForm {
  // Measured: Node makes a folder whose name holds a lone surrogate under another name, with
  // U+FFFD in its place, and a child process gets that other name too.
  if (text.includes(NULL_CHARACTER) || !text.isWellFormed()) {
    return { ok: false, problem: 'bad_name' };
  }
  const paths = path[flavor];
  const root = paths.parse(text).root;
  if (!isWholeRoot(root, flavor)) {
    return { ok: false, problem: 'not_absolute' };
  }
  const folder = paths.resolve(text);
  // The names of the resolved folder are read: a name that '..' takes away never reaches the disk.
  const isRefusedByWindows = flavor === 'win32' && hasBadName(folder);
  if (isRefusedByWindows) {
    return { ok: false, problem: 'bad_name' };
  }
  return { ok: true, folder };
}

function isWholeRoot(root: string, flavor: PathFlavor): boolean {
  if (flavor === 'win32') {
    return DRIVE_ROOT.test(root);
  }
  return root === POSIX_ROOT;
}

function hasBadName(folder: string): boolean {
  const root = path.win32.parse(folder).root;
  const names = folder.slice(root.length).split(path.win32.sep);
  return names.some(isBadName);
}

// Measured: Node's mkdir creates a folder named nul, con, com1 or aux.txt, or one whose name ends
// in a dot or a space, and Windows programs then cannot open it.
function isBadName(name: string): boolean {
  const hasBadEnd = name.endsWith('.') || name.endsWith(' ');
  return hasBadEnd || hasForbiddenCharacter(name) || DEVICE_NAME.test(name);
}

function hasForbiddenCharacter(name: string): boolean {
  for (const char of name) {
    const isControl = (char.codePointAt(0) ?? 0) < SPACE_CODE;
    if (isControl || FORBIDDEN_CHARACTERS.includes(char)) {
      return true;
    }
  }
  return false;
}
