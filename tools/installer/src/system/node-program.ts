import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { NodePin, StageSources } from '../types/stage.ts';

// The Node the installed program runs on. NODE_VERSION in scripts/check-linux.sh, with its own
// sha256 for Linux, and licenses/node.txt are of the same release: they move together.
export const NODE_VERSION = 'v24.21.0';
/** Of win-x64/node.exe, from https://nodejs.org/dist/v24.21.0/SHASUMS256.txt. */
export const NODE_EXE_SHA256 = 'ba4e6d110e8c1592a1ecd390f6b05f3da124b13871a5be62b341a07a853c6c32';

/** The file's sha256, in lower-case hexadecimal. */
export async function fileSha256(path: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
}

/** The program, once its version and then its bytes are those of the pinned Node. */
export async function pinnedNode(
  program: string,
  version: string,
  pin: NodePin = { version: NODE_VERSION, sha256: NODE_EXE_SHA256 },
): Promise<StageSources['node']> {
  if (version !== pin.version) {
    throw new Error(`the stage takes Node ${pin.version}, and ${program} is ${version}`);
  }
  // Taken before the wait: the caller's object may change while the file is read.
  const { sha256: pinnedSha256 } = pin;
  const sha256 = await fileSha256(program);
  if (sha256 !== pinnedSha256) {
    throw new Error(
      `${program} is not the Node ${version} its makers published: its sha256 is ${sha256} in place of ${pinnedSha256}`,
    );
  }
  return { program, version, sha256 };
}
