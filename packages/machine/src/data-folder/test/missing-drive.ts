import { realpath } from 'node:fs/promises';

// From the end of the alphabet, where drives are seldom given letters.
const DRIVE_LETTERS = 'ZYXWVUTSRQPONMLKJIHGFED';

async function isMissing(root: string): Promise<boolean> {
  try {
    await realpath(root);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** Windows only: the root of a drive letter that names no drive here, or null when none is free. */
export async function missingDriveRoot(): Promise<string | null> {
  for (const letter of DRIVE_LETTERS) {
    const root = `${letter}:\\`;
    if (await isMissing(root)) {
      return root;
    }
  }
  return null;
}
