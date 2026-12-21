import { mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureUtf8Manifests,
  manifestPath,
  UTF8_MANIFEST_TEXT,
} from '@mythori/data/database/index.ts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { BUNDLE_LIMIT_MS } from '../../src/system/bundle.ts';
import { buildStage } from '../../src/system/stage.ts';
import { listTree } from '../../src/system/stage-folder.ts';
import {
  BACKEND_BUNDLE,
  LICENCE_TEXTS,
  NODE_PROGRAM,
  PACKAGE_ENTRIES,
  PACKAGE_PROGRAMS,
  STAGE_MARK,
  STAGE_MARK_TEXT,
  STAGE_REPORT,
  STAGED_MIGRATIONS,
  STAGED_PACKAGE,
} from '../../src/tools/layout.ts';
import type { StageSources } from '../../src/types/stage.ts';
import { fakeSources, writeFiles } from '../fake-sources.ts';
import { peFile } from '../pe-file.ts';

// Two builds of a small stage, each with a bundle that may take its own limit.
const TEST_LIMIT_MS = 2 * BUNDLE_LIMIT_MS + 60_000;
// The fake sources written, or all of a test's files removed.
const FILES_LIMIT_MS = 60_000;
const BACK_MS = 10_000;
const LIBRARIES = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];

// Run right after the build's last copy, before it reads the stage back; it spoils the stage.
const lastCopy = vi.hoisted(() => ({ after: async (): Promise<void> => {} }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...original,
    copyFile: async (from: string, to: string, mode?: number): Promise<void> => {
      await original.copyFile(from, to, mode);
      if (to.endsWith('postgresql.txt')) {
        await lastCopy.after();
      }
    },
  };
});

let root: string;
let stage: string;
let sources: StageSources;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mythori-stage-build-'));
  stage = join(root, 'stage');
  sources = await fakeSources(join(root, 'sources'));
}, FILES_LIMIT_MS);

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}, FILES_LIMIT_MS);

function inStage(path: string): string {
  return join(stage, path);
}

function inPackage(path: string): string {
  return join(stage, STAGED_PACKAGE, path);
}

async function expectCopied(staged: string, source: string): Promise<void> {
  expect((await readFile(staged)).equals(await readFile(source))).toBe(true);
}

const programs = Object.values(PACKAGE_PROGRAMS);

describe('buildStage', { timeout: TEST_LIMIT_MS }, () => {
  test("puts the program's files in their places, and of the package only what is needed", async () => {
    await buildStage(sources, stage);
    await expectCopied(inStage(NODE_PROGRAM), sources.node.program);
    expect(await readFile(inStage(BACKEND_BUNDLE), 'utf8')).toContain('the backend');
    for (const name of ['0000_x.sql', 'meta/_journal.json']) {
      const staged = join(inStage(STAGED_MIGRATIONS), name);
      await expectCopied(staged, join(sources.migrationsFolder, name));
    }
    for (const name of LICENCE_TEXTS) {
      await expectCopied(inStage(`licenses/${name}`), join(sources.licenceFolder, name));
    }
    expect((await readdir(inPackage(''))).sort()).toEqual([...PACKAGE_ENTRIES].sort());
    for (const name of ['package.json', 'dist/index.js', 'native/share/a.txt', ...programs]) {
      await expectCopied(inPackage(name), join(sources.postgresPackage, name));
    }
  });

  test('gives each PostgreSQL program its manifest, not newer than the program', async () => {
    await buildStage(sources, stage);
    for (const program of programs) {
      const path = inPackage(program);
      expect(await readFile(manifestPath(path), 'utf8')).toBe(UTF8_MANIFEST_TEXT);
      const programTime = (await stat(path, { bigint: true })).mtimeNs;
      const manifestTime = (await stat(manifestPath(path), { bigint: true })).mtimeNs;
      expect(programTime).toBeGreaterThanOrEqual(manifestTime);
    }
  });

  test('puts beside the PostgreSQL programs the libraries they need, and no other', async () => {
    await buildStage(sources, stage);
    const besidePrograms = await readdir(inPackage('native/bin'));
    expect(besidePrograms.filter((name) => name.endsWith('.dll')).sort()).toEqual(LIBRARIES);
    for (const name of LIBRARIES) {
      await expectCopied(inPackage(`native/bin/${name}`), join(sources.vcFolder, name));
    }
  });

  test('gives a report of every file to carry, and keeps the same in the stage', async () => {
    const report = await buildStage(sources, stage);
    expect(JSON.parse(await readFile(inStage(STAGE_REPORT), 'utf8'))).toEqual(report);
    expect(report.node).toEqual({ version: 'v1.2.3', sha256: sources.node.sha256 });
    expect(report.vcLibraries).toEqual({ folder: sources.vcFolder, names: LIBRARIES });
    const carried = (await listTree(stage)).filter(
      ({ path, isFolder }) => !isFolder && /^(?:runtime|licenses)\//.test(path),
    );
    expect(report.files).toEqual(carried.map(({ path, bytes }) => ({ path, bytes })));
    const total = carried.reduce((sum, { bytes }) => sum + bytes, 0);
    expect(report.totalBytes).toBe(total);
  });

  test('leaves the running program no manifest to repair', async () => {
    await buildStage(sources, stage);
    // Set back, so that a repair, which takes the present moment, cannot fall on the same time.
    for (const program of programs) {
      const path = inPackage(program);
      const back = new Date(Date.now() - BACK_MS);
      await utimes(manifestPath(path), back, back);
      const after = new Date(back.getTime() + 1);
      await utimes(path, after, after);
    }
    const before = await listTree(stage);
    const [initdb, postgres, pgCtl] = [
      inPackage(PACKAGE_PROGRAMS.initdb),
      inPackage(PACKAGE_PROGRAMS.postgres),
      inPackage(PACKAGE_PROGRAMS.pgCtl),
    ];
    await ensureUtf8Manifests({ initdb, postgres, pgCtl });
    expect(await listTree(stage)).toEqual(before);
  });

  test('replaces an earlier stage whole', async () => {
    const first = await buildStage(sources, stage);
    await writeFiles(stage, { 'runtime/stray.txt': 'left by something' });
    expect(await buildStage(sources, stage)).toEqual(first);
    expect(await readdir(inStage('runtime'))).not.toContain('stray.txt');
    expect(await readFile(inStage(STAGE_MARK), 'utf8')).toBe(STAGE_MARK_TEXT);
  });

  test('finds a library whose file name has capital letters, and keeps that name', async () => {
    const { vcFolder } = sources;
    await rename(join(vcFolder, 'vcruntime140.dll'), join(vcFolder, 'VCRUNTIME140.dll'));
    const report = await buildStage(sources, stage);
    expect(await readdir(inPackage('native/bin'))).toContain('VCRUNTIME140.dll');
    expect(report.vcLibraries.names).toContain('VCRUNTIME140.dll');
  });

  test('builds from a package whose programs have their manifests already', async () => {
    const [initdb, postgres, pgCtl] = [
      join(sources.postgresPackage, PACKAGE_PROGRAMS.initdb),
      join(sources.postgresPackage, PACKAGE_PROGRAMS.postgres),
      join(sources.postgresPackage, PACKAGE_PROGRAMS.pgCtl),
    ];
    await ensureUtf8Manifests({ initdb, postgres, pgCtl });
    await writeFiles(sources.postgresPackage, {
      [manifestPath(PACKAGE_PROGRAMS.initdb)]: 'of an earlier version',
    });
    await buildStage(sources, stage);
    expect(await readFile(manifestPath(inPackage(PACKAGE_PROGRAMS.initdb)), 'utf8')).toBe(
      UTF8_MANIFEST_TEXT,
    );
  });

  test('builds from the sources as they were given, whatever happens to them after the call', async () => {
    const given = structuredClone(sources);
    const building = buildStage(sources, stage);
    sources.node.sha256 = 'changed';
    for (const place of ['migrationsFolder', 'licenceFolder', 'vcFolder'] as const) {
      sources[place] = join(root, 'elsewhere');
    }
    const report = await building;
    expect(report.node.sha256).toBe(given.node.sha256);
    expect(report.vcLibraries.folder).toBe(given.vcFolder);
  });
});

describe('buildStage leaves an earlier stage as it was and refuses', {
  timeout: TEST_LIMIT_MS,
}, () => {
  /** Tries to build over an earlier stage, and expects the reasons and no change. */
  async function expectRefused(...reasons: string[]): Promise<void> {
    const before = await listTree(stage);
    const building = buildStage(sources, stage);
    for (const reason of reasons) {
      await expect(building).rejects.toThrow(reason);
    }
    expect(await listTree(stage)).toEqual(before);
  }

  beforeEach(async () => {
    await writeFiles(stage, {
      [STAGE_MARK]: STAGE_MARK_TEXT,
      [STAGE_REPORT]: '{}',
      'runtime/old.txt': 'of the earlier stage',
    });
  }, FILES_LIMIT_MS);

  test('a library folder without a library that another one needs', async () => {
    await rm(join(sources.vcFolder, 'vcruntime140_1.dll'));
    await expectRefused('vcruntime140_1.dll', sources.vcFolder);
  });

  test('a package that carries a Visual C++ library itself', async () => {
    await writeFiles(sources.postgresPackage, { 'native/bin/vcruntime140.dll': peFile() });
    const path = join(sources.postgresPackage, 'native/bin/vcruntime140.dll');
    await expectRefused('carries its own', path);
  });

  test('libraries older than the linker of a PostgreSQL program', async () => {
    const newer = peFile({ linker: [14, 50], imports: ['VCRUNTIME140.dll'] });
    await writeFiles(sources.postgresPackage, { [PACKAGE_PROGRAMS.initdb]: newer });
    await expectRefused('14.44', '14.50');
  });

  test('a Node that needs a Visual C++ library', async () => {
    await writeFiles(root, { 'sources/node.exe': peFile({ imports: ['VCRUNTIME140.dll'] }) });
    await expectRefused(`${sources.node.program} imports vcruntime140.dll`);
  });

  test('a library of the package that is not a program file', async () => {
    await writeFiles(sources.postgresPackage, { 'native/lib/ext.dll': 'text' });
    const path = join(sources.postgresPackage, 'native/lib/ext.dll');
    await expectRefused(path, 'not a program file');
  });

  test('a package without its licence', async () => {
    await rm(join(sources.postgresPackage, 'LICENSE.md'));
    await expectRefused('the whole PostgreSQL package', 'LICENSE.md');
  });

  test('a licence text that is missing', async () => {
    await rm(join(sources.licenceFolder, 'postgresql.txt'));
    await expectRefused('the licence texts', join(sources.licenceFolder, 'postgresql.txt'));
  });

  test('a licence text that is empty', async () => {
    await writeFiles(sources.licenceFolder, { 'node.txt': '' });
    await expectRefused(`${join(sources.licenceFolder, 'node.txt')} is empty`);
  });

  test('migrations without their journal', async () => {
    await rm(join(sources.migrationsFolder, 'meta/_journal.json'));
    await expectRefused('the journal of the migrations', '_journal.json');
  });

  test('a migrations folder without a migration', async () => {
    await rm(join(sources.migrationsFolder, '0000_x.sql'));
    await expectRefused(`${sources.migrationsFolder} holds no .sql file`);
  });

  test("a backend that cannot be bundled, with the bundler's reason", async () => {
    await writeFiles(sources.repositoryRoot, { 'main.ts': 'const = 1;\n' });
    await expectRefused('main.ts:1:6: ERROR:');
  });

  test('a stage folder that is not empty and has no mark, before it bundles', async () => {
    await rm(inStage(STAGE_MARK));
    await writeFiles(sources.repositoryRoot, { 'main.ts': 'const = 1;\n' });
    await expectRefused('is not a stage');
  });
});

describe('buildStage reports no whole stage', { timeout: TEST_LIMIT_MS }, () => {
  afterEach(() => {
    lastCopy.after = async () => {};
  });

  async function expectNoWholeStage(...reasons: string[]): Promise<void> {
    const building = buildStage(sources, stage);
    for (const reason of reasons) {
      await expect(building).rejects.toThrow(reason);
    }
    expect(await readdir(stage)).not.toContain(STAGE_REPORT);
  }

  test('when the staged Node has another sha256 than the source was said to have', async () => {
    const { sha256 } = sources.node;
    sources.node.sha256 = 'f'.repeat(64);
    await expectNoWholeStage(sha256, 'f'.repeat(64));
  });

  test('when a file of the package came out shorter', async () => {
    lastCopy.after = () => writeFile(inPackage('native/share/a.txt'), '');
    await expectNoWholeStage('the staged PostgreSQL files', 'in 1: native/share/a.txt');
  });

  test('when a migration did not come', async () => {
    lastCopy.after = () => rm(join(inStage(STAGED_MIGRATIONS), '0000_x.sql'));
    await expectNoWholeStage('the staged migrations', 'in 1: 0000_x.sql');
  });

  test('when a manifest has another text of the same length', async () => {
    const text = UTF8_MANIFEST_TEXT.replace('>UTF-8<', '>UTF-7<');
    expect(text).not.toBe(UTF8_MANIFEST_TEXT);
    lastCopy.after = () => writeFile(manifestPath(inPackage(PACKAGE_PROGRAMS.postgres)), text);
    await expectNoWholeStage('postgres.exe.manifest has another text');
  });

  test('when a program is older than its manifest', async () => {
    const back = new Date(Date.now() - BACK_MS);
    lastCopy.after = () => utimes(inPackage(PACKAGE_PROGRAMS.pgCtl), back, back);
    await expectNoWholeStage('pg_ctl.exe is older than its manifest');
  });
});
