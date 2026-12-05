import { constants, type Stats } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { masterKeyFromText } from '../tools/master-key.ts';
import type { MasterKey } from '../types/keys.ts';

// A read-only open of a named pipe waits for a writer, forever when none comes, and the server
// would wait with it. Without blocking the open returns at once and the pipe is refused as not a
// regular file. A regular file reads the same either way; Windows has no such flag.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

// Windows keeps no such mode: Node reads 666, or 444 for a read-only file, whatever the file's
// access list says, so the check would refuse every file there. On Windows the access list
// guards the file.
const HAS_FILE_MODES = process.platform !== 'win32';
// The group's and the others' permission bits.
const SHARED_PERMISSION_BITS = 0o077;
const PERMISSION_BITS = 0o777;
const OCTAL_MODE_DIGITS = 4;

/**
 * The master key a server keeps in a file only its owner can read. The file is read, never
 * created or changed; every error names the path and never the file's content.
 */
export async function readMasterKeyFile(path: string): Promise<MasterKey> {
  let handle: FileHandle;
  try {
    handle = await open(path, OPEN_FLAGS);
  } catch (error) {
    throw unreadableFile(path, error);
  }
  try {
    const text = await readOwnersText(handle, path);
    return masterKeyOfFile(text, path);
  } finally {
    await handle.close();
  }
}

// The file is checked and read through one open handle, so the file read is the file checked.
async function readOwnersText(handle: FileHandle, path: string): Promise<string> {
  let stats: Stats;
  try {
    stats = await handle.stat();
  } catch (error) {
    throw unreadableFile(path, error);
  }
  if (!stats.isFile()) {
    throw new Error(`the master key file is not a regular file: ${path}`);
  }
  const isShared = (stats.mode & SHARED_PERMISSION_BITS) !== 0;
  if (HAS_FILE_MODES && isShared) {
    const mode = (stats.mode & PERMISSION_BITS).toString(8).padStart(OCTAL_MODE_DIGITS, '0');
    throw new Error(
      `the master key file grants rights to others than its owner (mode ${mode}); give them none, for example with mode 0600: ${path}`,
    );
  }
  try {
    return await handle.readFile('utf8');
  } catch (error) {
    throw unreadableFile(path, error);
  }
}

function masterKeyOfFile(text: string, path: string): MasterKey {
  try {
    return masterKeyFromText(text.trim());
  } catch (error) {
    throw new Error(`the master key file does not hold a master key: ${path}`, { cause: error });
  }
}

function unreadableFile(path: string, cause: unknown): Error {
  return new Error(`could not read the master key file: ${path}`, { cause });
}
