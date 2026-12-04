import type { FileHandle } from 'node:fs/promises';

/** Writes the text into a file the caller opened, puts it on the disk and closes the file. */
export async function writeAndClose(handle: FileHandle, text: string): Promise<void> {
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}
