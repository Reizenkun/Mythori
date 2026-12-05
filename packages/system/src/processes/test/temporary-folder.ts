import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The limit of a kill test that sets none of its own, as it was beside the database tests:
// longer than a kill or a cleanup of the rounds waits by itself, so a hung one ends with its own
// reason, not as a test that timed out.
export const PROCESS_TEST_TIMEOUT_MS = 214_000;

const roots: string[] = [];

/** A new temporary folder, recorded before it is returned so that it is removed later. */
export async function temporaryFolder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'mythori-processes-'));
  roots.push(root);
  return root;
}

/** Removes every temporary folder made so far; a removal that fails fails the test. */
export async function removeTemporaryFolders(): Promise<void> {
  // Taken before the first wait: a folder made meanwhile is left to the next removal.
  const made = roots.splice(0);
  for (const [index, root] of made.entries()) {
    try {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      // The folder that failed and those not yet tried stay recorded for the next removal.
      roots.push(...made.slice(index));
      throw error;
    }
  }
}
