import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProgram } from '@mythori/system/processes/index.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { VSWHERE_LIMIT_MS, vcRuntimeFolder } from '../../src/system/vc-runtime.ts';

const TEST_LIMIT_MS = VSWHERE_LIMIT_MS + 30_000;
const PROGRAM_FILES = 'ProgramFiles(x86)';
const NEEDS_VISUAL_STUDIO = 'come from a Visual Studio with the C++ tools';

// Programs run as they do; one test gives an output in place of a run.
vi.mock('@mythori/system/processes/index.ts', { spy: true });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(process.platform !== 'win32')('vcRuntimeFolder', { timeout: TEST_LIMIT_MS }, () => {
  test('finds a folder of Visual C++ libraries on this machine', async () => {
    const { folder, version } = await vcRuntimeFolder();
    const names = await readdir(folder);
    expect(names.map((name) => name.toLowerCase())).toContain('vcruntime140.dll');
    expect(version.length).toBeGreaterThanOrEqual(2);
  });

  test('says what it needs when there is no vswhere', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'mythori-vc-runtime-'));
    try {
      vi.stubEnv(PROGRAM_FILES, empty);
      const finding = vcRuntimeFolder();
      await expect(finding).rejects.toThrow(NEEDS_VISUAL_STUDIO);
      await expect(finding).rejects.toThrow('vswhere.exe: not found');
    } finally {
      await rm(empty, { recursive: true });
    }
  });

  test('says what it needs when the folder of 32-bit programs is not named', async () => {
    vi.stubEnv(PROGRAM_FILES, undefined);
    const finding = vcRuntimeFolder();
    await expect(finding).rejects.toThrow(NEEDS_VISUAL_STUDIO);
    await expect(finding).rejects.toThrow(`${PROGRAM_FILES} is not set`);
  });

  test('says what it needs when vswhere finds no such library', async () => {
    vi.mocked(runProgram).mockResolvedValueOnce('\r\n');
    const finding = vcRuntimeFolder();
    await expect(finding).rejects.toThrow(NEEDS_VISUAL_STUDIO);
    await expect(finding).rejects.toThrow('vswhere found no VC');
  });
});
