import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stop } from 'esbuild';
import { describe, expect, test, vi } from 'vitest';
import { BUNDLE_LIMIT_MS, bundleBackend } from '../../src/system/bundle.ts';

// A file of its own: a bundle stopped at its limit ends esbuild for the whole process.

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const BACKEND_ENTRY = join(REPOSITORY_ROOT, 'apps/backend/src/main.ts');
const TEST_LIMIT_MS = BUNDLE_LIMIT_MS + 30_000;

// esbuild itself works as it is; the tests see which of its functions were called.
vi.mock('esbuild', { spy: true });

describe('the bundle of the backend', { timeout: TEST_LIMIT_MS }, () => {
  test("is stopped at its limit, and esbuild's process with it", async () => {
    const bundling = bundleBackend(BACKEND_ENTRY, REPOSITORY_ROOT, 1);
    await expect(bundling).rejects.toThrow('did not end within 1 ms');
    expect(stop).toHaveBeenCalledOnce();
  });

  test('is made after one that was stopped, and looks for the migrations beside itself', async () => {
    const bytes = await bundleBackend(BACKEND_ENTRY, REPOSITORY_ROOT);
    expect(bytes.byteLength).toBeGreaterThan(1_000_000);
    // Not compared as text: a failure would print the whole bundle.
    const isBesideItself = new TextDecoder().decode(bytes).includes('"./migrations"');
    expect(isBesideItself).toBe(true);
  });
});
