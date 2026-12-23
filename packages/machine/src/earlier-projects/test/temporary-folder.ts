import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// No folder of this name may be left in the system's temporary folder after a run.
const TEMPORARY_PREFIX = 'mythori-earlier-projects-test-';

const roots: string[] = [];

/** A new empty folder in the system's temporary folder, removed by removeTemporaryFolders. */
export async function temporaryFolder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), TEMPORARY_PREFIX));
  roots.push(root);
  return root;
}

/** For afterEach: removes every temporary folder of the test; a removal that fails fails it. */
export async function removeTemporaryFolders(): Promise<void> {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
