import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

/** The file's sha256, in lower-case hexadecimal. */
export async function fileSha256(path: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
}
