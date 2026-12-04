import { execFile } from 'node:child_process';
import { chmod, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);

const IS_WINDOWS = process.platform === 'win32';

/** The code of a file system call that a rule on access refused. */
export const DENIED_CAUSE = IS_WINDOWS ? 'EPERM' : 'EACCES';

/** Root writes through every rule on access, so a test of a denied folder means nothing there. */
export const IS_ROOT = process.getuid?.() === 0;
export const ROOT_SKIP_NOTE = 'root writes through every rule on access';

// Everyone, by SID, since the group's name differs by the system's language.
const EVERYONE = '*S-1-1-0';
const ICACLS_LIMIT_MS = 10_000;
const READ_ONLY_MODE = 0o555;

async function icacls(args: string[]): Promise<void> {
  const systemRoot = process.env.SystemRoot;
  if (systemRoot === undefined) {
    throw new Error('SystemRoot is not set, so icacls.exe cannot be found');
  }
  const program = join(systemRoot, 'System32', 'icacls.exe');
  await runFile(program, args, { timeout: ICACLS_LIMIT_MS, windowsHide: true });
}

/**
 * Runs `work` while no file and no folder can be made in `folder`. The rule is undone after,
 * also when `work` fails or the rule was set only in part.
 */
export async function whileDenied<T>(folder: string, work: () => Promise<T>): Promise<T> {
  if (IS_WINDOWS) {
    return whileIcaclsDeny(folder, `${EVERYONE}:(WD,AD)`, work);
  }
  const { mode } = await stat(folder);
  try {
    await chmod(folder, READ_ONLY_MODE);
    return await work();
  } finally {
    await chmod(folder, mode);
  }
}

/**
 * Windows only. Runs `work` while folders can be made below `folder` but no file can be made in
 * them: the rule passes to every folder made below it.
 */
export function whileFilesDeniedBelow<T>(folder: string, work: () => Promise<T>): Promise<T> {
  return whileIcaclsDeny(folder, `${EVERYONE}:(OI)(CI)(WD)`, work);
}

async function whileIcaclsDeny<T>(
  folder: string,
  rule: string,
  work: () => Promise<T>,
): Promise<T> {
  try {
    await icacls([folder, '/deny', rule]);
    return await work();
  } finally {
    await icacls([folder, '/remove:d', EVERYONE]);
  }
}
