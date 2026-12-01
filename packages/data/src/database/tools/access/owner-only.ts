import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProgram } from '../run-program.ts';

const OWNER_ONLY_FOLDER_MODE = 0o700;
const OWNER_ONLY_FILE_MODE = 0o600;
const GROUP_AND_OTHER_BITS = 0o077;
const PERMISSION_BITS = 0o777;
// Trustees by SID, since their names differ by the system's language: the owner of the object
// and the system itself.
const OWNER_RIGHTS_SID = '*S-1-3-4';
const SYSTEM_SID = '*S-1-5-18';
// How the access list writes those two, by name or by SID.
const OWNER_ONLY_TRUSTEES = new Set(['OW', 'SY', 'S-1-3-4', 'S-1-5-18']);
const DACL_PREFIX = 'D:';
const AUDIT_PREFIX = 'S:';
const ENTRY_FIELDS = 6;

function icaclsPath(): string {
  const systemRoot = process.env.SystemRoot;
  if (systemRoot === undefined) {
    throw new Error('SystemRoot is not set, so icacls cannot be found');
  }
  return join(systemRoot, 'System32', 'icacls.exe');
}

function isOwnerOnlyEntry(entry: string): boolean {
  const fields = entry.split(';');
  if (fields.length !== ENTRY_FIELDS) {
    return false;
  }
  const isAllow = fields[0] === 'A';
  const isInherited = (fields[1] ?? '').includes('ID');
  const isOurTrustee = OWNER_ONLY_TRUSTEES.has(fields[5] ?? '');
  return isAllow && !isInherited && isOurTrustee;
}

/**
 * Whether an access list in Windows' own notation lets only the owner and the system in:
 * cut off from its parent, and each entry an allowing one of its own for one of those two.
 */
export function isOwnerOnlyDescriptor(descriptor: string): boolean {
  if (!descriptor.startsWith(DACL_PREFIX)) {
    return false;
  }
  const afterPrefix = descriptor.slice(DACL_PREFIX.length);
  const auditStart = afterPrefix.indexOf(AUDIT_PREFIX);
  const discretionary = auditStart === -1 ? afterPrefix : afterPrefix.slice(0, auditStart);
  const firstOpen = discretionary.indexOf('(');
  const lastClose = discretionary.lastIndexOf(')');
  const hasEntries = firstOpen !== -1 && lastClose > firstOpen;
  const endsWithEntry = lastClose === discretionary.length - 1;
  if (!hasEntries || !endsWithEntry) {
    return false;
  }
  const isCutOffFromParent = discretionary.slice(0, firstOpen).includes('P');
  if (!isCutOffFromParent) {
    return false;
  }
  const entries = discretionary.slice(firstOpen + 1, lastClose).split(')(');
  return entries.every((entry) => isOwnerOnlyEntry(entry));
}

/** The access list of a file or folder in Windows' own notation, which no system language changes. */
export async function readAccessDescriptor(path: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mythori-access-'));
  try {
    const saved = join(folder, 'access');
    await runProgram(icaclsPath(), [path, '/save', saved]);
    const text = await readFile(saved, 'utf16le');
    const lines: string[] = [];
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed !== '') {
        lines.push(trimmed);
      }
    }
    // icacls writes the object's name, then its access list.
    const descriptor = lines[1];
    if (descriptor === undefined) {
      throw new Error(`icacls saved no access list for ${path}`);
    }
    return descriptor;
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function closeOnWindows(path: string, isFolder: boolean): Promise<void> {
  const inheritance = isFolder ? '(OI)(CI)' : '';
  await runProgram(icaclsPath(), [
    path,
    '/inheritance:r',
    '/grant:r',
    `${OWNER_RIGHTS_SID}:${inheritance}F`,
    `${SYSTEM_SID}:${inheritance}F`,
  ]);
  const descriptor = await readAccessDescriptor(path);
  if (!isOwnerOnlyDescriptor(descriptor)) {
    throw new Error(`could not close ${path} to its owner: its access list reads ${descriptor}`);
  }
}

async function closeElsewhere(path: string, isFolder: boolean): Promise<void> {
  await chmod(path, isFolder ? OWNER_ONLY_FOLDER_MODE : OWNER_ONLY_FILE_MODE);
  const stats = await stat(path);
  const isOpenToOthers = (stats.mode & GROUP_AND_OTHER_BITS) !== 0;
  if (isOpenToOthers) {
    const mode = (stats.mode & PERMISSION_BITS).toString(8);
    throw new Error(`could not close ${path} to its owner: its mode is ${mode}`);
  }
}

/**
 * Lets only the owner, and on Windows the system, into a file or folder this code has just
 * made, and reads back that it is so. On Windows a file's mode means nothing: it takes the
 * rights of the folder it lies in, which may let every user of the machine read it.
 */
export async function makeOwnerOnly(path: string): Promise<void> {
  const stats = await stat(path);
  const isFolder = stats.isDirectory();
  if (process.platform === 'win32') {
    await closeOnWindows(path, isFolder);
    return;
  }
  await closeElsewhere(path, isFolder);
}
