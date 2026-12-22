import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  ensureUtf8Manifests,
  manifestPath,
  UTF8_MANIFEST_TEXT,
} from '../../system/utf8-manifests.ts';
import type { PostgresPrograms } from '../../types/database.ts';

// Lets a test act once, at the moment a program's time is about to be set: the only way to
// reach an order of two callers that random races do not produce. While a draft write error
// is set, every draft is written only in part and its write fails, as on a full disk.
const gate = vi.hoisted(() => ({
  beforeTimeIsSet: null as ((path: string) => Promise<void>) | null,
  draftWriteError: null as NodeJS.ErrnoException | null,
}));

const PARTIAL_DRAFT_CHARACTERS = 10;

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    writeFile: async (...args: Parameters<typeof real.writeFile>): Promise<void> => {
      const [file, data] = args;
      const error = gate.draftWriteError;
      const isDraft = typeof file === 'string' && file.endsWith('.tmp');
      if (error !== null && isDraft) {
        await real.writeFile(file, String(data).slice(0, PARTIAL_DRAFT_CHARACTERS));
        throw error;
      }
      await real.writeFile(...args);
    },
    utimes: async (path: string, accessTime: Date, modificationTime: Date): Promise<void> => {
      const pause = gate.beforeTimeIsSet;
      if (pause !== null) {
        gate.beforeTimeIsSet = null;
        await pause(path);
      }
      await real.utimes(path, accessTime, modificationTime);
    },
  };
});

const OLD_DATE = new Date('2020-01-01T00:00:00Z');
// Measured on Windows with the shared draft of one process: 413 of 500 such calls rejected,
// so five rounds of ten cannot all pass by luck.
const CONCURRENT_CALLS = 10;
const CONCURRENT_ROUNDS = 5;
// The fifty calls, three manifests each, take about 240 ms alone, but every step is the disk's,
// which the test does not control: beside a busy disk they ran past the runner's own 5 s.
const CONCURRENT_CALLS_LIMIT_MS = 60_000;
const OTHER_CALLER_LATER_MS = 5_000;

let folder: string;
let programs: PostgresPrograms;

function programList(): string[] {
  return [programs.initdb, programs.postgres, programs.pgCtl];
}

async function setProgramTimesToOldDate(): Promise<void> {
  for (const program of programList()) {
    await utimes(program, OLD_DATE, OLD_DATE);
  }
}

async function modificationTimes(paths: string[]): Promise<number[]> {
  const times: number[] = [];
  for (const path of paths) {
    const stats = await stat(path);
    times.push(stats.mtimeMs);
  }
  return times;
}

async function expectNoProgramOlderThanItsManifest(): Promise<void> {
  for (const program of programList()) {
    const [programTime, manifestTime] = await modificationTimes([program, manifestPath(program)]);
    expect(programTime).toBeGreaterThanOrEqual(manifestTime ?? Number.POSITIVE_INFINITY);
  }
}

async function expectNoDraftLeft(): Promise<void> {
  const names = await readdir(folder);
  expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([]);
}

async function standInPrograms(programsFolder: string): Promise<PostgresPrograms> {
  const standIns: PostgresPrograms = {
    initdb: join(programsFolder, 'initdb.exe'),
    postgres: join(programsFolder, 'postgres.exe'),
    pgCtl: join(programsFolder, 'pg_ctl.exe'),
  };
  for (const program of Object.values(standIns)) {
    await writeFile(program, 'a stand-in program');
  }
  return standIns;
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'mythori-manifests-'));
  programs = await standInPrograms(folder);
});

afterEach(async () => {
  gate.beforeTimeIsSet = null;
  gate.draftWriteError = null;
  await rm(folder, { recursive: true, force: true });
});

describe('ensureUtf8Manifests', () => {
  test('writes the UTF-8 manifest beside each program on the first call', async () => {
    await ensureUtf8Manifests(programs);
    for (const program of programList()) {
      expect(await readFile(manifestPath(program), 'utf8')).toBe(UTF8_MANIFEST_TEXT);
    }
    await expectNoDraftLeft();
  });

  test('ten calls at once all put the same manifests in place and leave no draft', {
    timeout: CONCURRENT_CALLS_LIMIT_MS,
  }, async () => {
    for (let round = 0; round < CONCURRENT_ROUNDS; round++) {
      const roundFolder = await mkdtemp(join(folder, 'round-'));
      const roundPrograms = await standInPrograms(roundFolder);
      const calls = Array.from({ length: CONCURRENT_CALLS }, () =>
        ensureUtf8Manifests(roundPrograms),
      );
      await Promise.all(calls);
      for (const program of Object.values(roundPrograms)) {
        expect(await readFile(manifestPath(program), 'utf8')).toBe(UTF8_MANIFEST_TEXT);
      }
      const names = await readdir(roundFolder);
      expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([]);
    }
  });

  test('gives up with the read error when the manifest path is a folder', async () => {
    await mkdir(manifestPath(programs.initdb));
    await expect(ensureUtf8Manifests(programs)).rejects.toThrow();
    await expectNoDraftLeft();
  });

  test('removes a draft that could not be written to its end and reports the write error', async () => {
    const error: NodeJS.ErrnoException = new Error('no space left on device');
    error.code = 'ENOSPC';
    gate.draftWriteError = error;
    await expect(ensureUtf8Manifests(programs)).rejects.toThrow('no space left on device');
    await expectNoDraftLeft();
  });

  test('moves the modification time of each program it gave a manifest', async () => {
    await setProgramTimesToOldDate();
    await ensureUtf8Manifests(programs);
    for (const time of await modificationTimes(programList())) {
      expect(time).toBeGreaterThan(OLD_DATE.getTime());
    }
    await expectNoProgramOlderThanItsManifest();
  });

  test('sets the time of a program left older than a manifest already in place', async () => {
    for (const program of programList()) {
      await writeFile(manifestPath(program), UTF8_MANIFEST_TEXT, 'utf8');
    }
    await setProgramTimesToOldDate();
    await ensureUtf8Manifests(programs);
    await expectNoProgramOlderThanItsManifest();
    const files = [...programList(), ...programList().map(manifestPath)];
    const before = await modificationTimes(files);
    await ensureUtf8Manifests(programs);
    expect(await modificationTimes(files)).toEqual(before);
  });

  test('sets the time again when another caller replaced the manifest after its time was read', async () => {
    await setProgramTimesToOldDate();
    let pausedAt = '';
    gate.beforeTimeIsSet = async (program) => {
      pausedAt = program;
      // What another caller does at this moment: its own draft, stamped later, renamed onto
      // the manifest.
      const path = manifestPath(program);
      const draftPath = `${path}.other-caller.tmp`;
      await writeFile(draftPath, UTF8_MANIFEST_TEXT, 'utf8');
      const manifestStats = await stat(path);
      const later = new Date(manifestStats.mtimeMs + OTHER_CALLER_LATER_MS);
      await utimes(draftPath, later, later);
      await rename(draftPath, path);
    };
    await ensureUtf8Manifests(programs);
    expect(pausedAt).toBe(programs.initdb);
    await expectNoProgramOlderThanItsManifest();
  });

  test('touches no file when every manifest is already in place', async () => {
    await ensureUtf8Manifests(programs);
    const files = [...programList(), ...programList().map(manifestPath)];
    const before = await modificationTimes(files);
    await ensureUtf8Manifests(programs);
    expect(await modificationTimes(files)).toEqual(before);
    await expectNoDraftLeft();
  });

  test('replaces a manifest with other text and moves only its own program', async () => {
    await ensureUtf8Manifests(programs);
    const others = [programs.initdb, programs.pgCtl];
    const otherFiles = [...others, ...others.map(manifestPath)];
    const otherTimesBefore = await modificationTimes(otherFiles);
    // An old time, so a program left untouched cannot pass the order check below by accident.
    await utimes(programs.postgres, OLD_DATE, OLD_DATE);
    await writeFile(manifestPath(programs.postgres), 'another manifest');
    await ensureUtf8Manifests(programs);
    expect(await readFile(manifestPath(programs.postgres), 'utf8')).toBe(UTF8_MANIFEST_TEXT);
    const [postgresTime, manifestTime] = await modificationTimes([
      programs.postgres,
      manifestPath(programs.postgres),
    ]);
    expect(postgresTime).toBeGreaterThanOrEqual(manifestTime ?? Number.POSITIVE_INFINITY);
    expect(await modificationTimes(otherFiles)).toEqual(otherTimesBefore);
    await expectNoDraftLeft();
  });
});
