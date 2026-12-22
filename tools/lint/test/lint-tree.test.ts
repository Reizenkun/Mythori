import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { LINT_TREE_TIMEOUT_MS, lintTree } from './lint-tree.ts';

type BiomeEnd = Pick<SpawnSyncReturns<string>, 'error' | 'status' | 'signal'>;

// No Biome is started: a test sets how its run ended.
const biome = vi.hoisted(() => ({
  end: { status: 0, signal: null } as BiomeEnd,
}));

vi.mock('node:child_process', () => ({
  spawnSync: vi.fn(() => ({ stdout: '', stderr: '', ...biome.end })),
}));

function errorWithCode(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`spawnSync biome ${code}`);
  error.code = code;
  return error;
}

function lintError(): unknown {
  try {
    lintTree({});
  } catch (error) {
    return error;
  }
  throw new Error('lintTree did not fail');
}

beforeEach(() => {
  vi.mocked(spawnSync).mockClear();
});

test('a Biome cut off at its limit is reported as such, with the cause', () => {
  const timeoutError = errorWithCode('ETIMEDOUT');
  biome.end = { error: timeoutError, status: null, signal: 'SIGKILL' };
  const error = lintError();
  expect(error).toMatchObject({
    message: expect.stringMatching(/did not end within \d+ ms and was cut off/),
  });
  expect(error).toHaveProperty('cause', timeoutError);
});

// A limit on Biome's launcher, a script Node runs, would leave the native program running.
test('the native Biome is started itself, and ended by force below the limit of the tests', () => {
  biome.end = { error: errorWithCode('ETIMEDOUT'), status: null, signal: 'SIGKILL' };
  lintError();
  expect(spawnSync).toHaveBeenCalledTimes(1);
  const [program, biomeArguments, options] = vi.mocked(spawnSync).mock.calls[0] ?? [];
  expect(program).not.toBe(process.execPath);
  expect(['biome', 'biome.exe']).toContain(basename(program ?? ''));
  expect(biomeArguments?.[0]).toBe('lint');
  expect(options?.killSignal).toBe('SIGKILL');
  expect(options?.timeout).toBeGreaterThan(0);
  expect(options?.timeout).toBeLessThan(LINT_TREE_TIMEOUT_MS);
  expect(options?.maxBuffer).toBe(1024 * 1024);
});

test('a Biome ended for the size of its report is reported as such, with the cause', () => {
  const bufferError = errorWithCode('ENOBUFS');
  biome.end = { error: bufferError, status: null, signal: 'SIGTERM' };
  const error = lintError();
  expect(error).toMatchObject({
    message: expect.stringContaining('Biome printed more than 1048576 bytes'),
  });
  expect(error).not.toMatchObject({ message: expect.stringContaining('did not start') });
  expect(error).toHaveProperty('cause', bufferError);
});

test('a Biome that is not there is reported as one that did not start', () => {
  biome.end = { error: errorWithCode('ENOENT'), status: null, signal: null };
  expect(lintError()).toMatchObject({ message: expect.stringContaining('Biome did not start') });
});

test('a Biome ended by a signal from outside is reported with the signal', () => {
  biome.end = { status: null, signal: 'SIGKILL' };
  expect(lintError()).toMatchObject({
    message: expect.stringContaining('Biome exited with SIGKILL'),
  });
});

test('a Biome that failed is reported with its exit code', () => {
  biome.end = { status: 2, signal: null };
  expect(lintError()).toMatchObject({ message: expect.stringContaining('Biome exited with 2') });
});
