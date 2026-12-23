import { mkdir } from 'node:fs/promises';

/** Makes the folder. It throws when anything is at the path already, an empty folder too. */
export async function makeNewFolder(path: string): Promise<void> {
  try {
    await mkdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('there is something at this path already: name one where there is nothing', {
        cause: error,
      });
    }
    throw error;
  }
}
