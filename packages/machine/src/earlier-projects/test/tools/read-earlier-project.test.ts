import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { temporaryFolder } from '../../../test-temporary-folder/index.ts';
import { boundedRead } from '../../system/bounded-read.ts';
import { readHeld } from '../../system/held-bytes.ts';
import {
  EARLIER_READ_LIMIT_MS,
  READER_END_GRACE_MS,
  readEarlierProject,
} from '../../tools/read-earlier-project.ts';
import type { EarlierRead } from '../../types/earlier-read.ts';
import { buildEarlierFile, changeFile, FIRST_PROJECT } from '../earlier-file.ts';
import { closeOpenedFiles } from '../opened-file.ts';
import { DESCRIBED_WINDOWS } from '../project-rows.ts';

// The read, the end of its thread after a stop, and what the test does beside them.
const READ_WAIT_MS = 30_000;
const OWN_WORK_MS = 10_000;
const READ_TEST_MS = READ_WAIT_MS + READER_END_GRACE_MS + OWN_WORK_MS;

vi.mock('../../system/bounded-read.ts', { spy: true });
vi.mock('../../system/held-bytes.ts', { spy: true });

afterEach(async () => {
  vi.useRealTimers();
  vi.resetAllMocks();
  await closeOpenedFiles();
});

const REFUSED: EarlierRead = {
  kind: 'refused',
  reason: 'no_project',
  detail: 'none',
  readerEnded: false,
};

test.runIf(process.platform === 'win32')(
  'reads a project out of the file, and leaves the file free',
  { timeout: READ_TEST_MS },
  async () => {
    const file = join(await temporaryFolder(), 'app.db');
    buildEarlierFile(file);
    changeFile(file, DESCRIBED_WINDOWS);
    const signal = AbortSignal.timeout(READ_WAIT_MS);
    const read = await readEarlierProject(file, FIRST_PROJECT, { signal });
    expect(read).toMatchObject({
      kind: 'read',
      bundle: { project: { name: 'First' } },
      counts: { lines: 3 },
      mapped: { entryScene: 'named' },
      readerEnded: true,
    });
    changeFile(file, `update app_projects set name = 'Free'`);
  },
);

test('gives the refusal of the file as it is, and starts no thread', async () => {
  const missing = join(await temporaryFolder(), 'missing.db');
  const read = await readEarlierProject(missing, FIRST_PROJECT);
  const reason = process.platform === 'win32' ? 'no_file' : 'cannot_know';
  expect(read).toMatchObject({ kind: 'refused', reason, readerEnded: true });
  expect(boundedRead).not.toHaveBeenCalled();
});

test("gives the thread the time the file left, and both the caller's stop", async () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  const spentMs = 70_000;
  const bytes = new Uint8Array(1);
  vi.mocked(readHeld).mockImplementationOnce(async () => {
    vi.advanceTimersByTime(spentMs);
    return { kind: 'read', bytes, place: 'C:/app.db' };
  });
  vi.mocked(boundedRead).mockResolvedValueOnce(REFUSED);
  const { signal } = new AbortController();
  await expect(readEarlierProject('app.db', 'p1', { signal })).resolves.toBe(REFUSED);
  const [file, heldSignal, limits] = vi.mocked(readHeld).mock.calls[0] ?? [];
  expect(file).toBe('app.db');
  expect(heldSignal).toBe(signal);
  expect(limits?.ms).toBe(EARLIER_READ_LIMIT_MS);
  expect(boundedRead).toHaveBeenCalledExactlyOnceWith(bytes, 'p1', {
    limitMs: EARLIER_READ_LIMIT_MS - spentMs,
    wholeLimitMs: EARLIER_READ_LIMIT_MS,
    graceMs: READER_END_GRACE_MS,
    signal,
  });
});
