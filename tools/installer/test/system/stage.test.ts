import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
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
import { listTree, removeTree } from '../../src/system/stage-folder.ts';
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
const CLEANUP_WINDOW_MS = 30_000;
const BACK_MS = 10_000;
const LIBRARIES = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];

// Run right before the build's first copy, when it has read its sources, and right after its last
// one, before it reads the stage back.
const copies = vi.hoisted(() => ({
  beforeFirst: async (): Promise<void> => {},
  afterLast: async (): Promise<void> => {},
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...original,
    copyFile: async (from: string, to: string, mode?: number): Promise<void> => {
      if (to.endsWith('node.exe')) {
        await copies.beforeFirst();
      }
      await original.copyFile(from, to, mode);
      if (to.endsWith('postgresql.txt')) {
        await copies.afterLast();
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
  copies.beforeFirst = async () => {};
  copies.afterLast = async () => {};
  await removeTree(root, CLEANUP_WINDOW_MS);
}, FILES_LIMIT_MS);

function inStage(path: string): string {
  return join(stage, path);
}

function inPackage(path: string): string {
  return join(stage, STAGED_PACKAGE, path);
}

/** Gives the file other bytes of the same size. */
async function changeByte(path: string): Promise<void> {
  const bytes = await readFile(path);
  const last = bytes.length - 1;
  bytes.writeUInt8(bytes.readUInt8(last) ^ 1, last);
  await writeFile(path, bytes);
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

  test('a Node with another sha256 than its sources name', async () => {
    const { sha256 } = sources.node;
    sources.node.sha256 = 'f'.repeat(64);
    await expectRefused(`${sources.node.program} has the sha256 ${sha256}`, 'f'.repeat(64));
  });

  test.skipIf(process.platform !== 'win32').each<[string, () => string, () => string]>([
    [
      'a folder of the package',
      () => join(sources.postgresPackage, 'native/link'),
      () => join(root, 'linked'),
    ],
    [
      'an entry of the package',
      () => join(sources.postgresPackage, 'native'),
      () => join(root, 'moved'),
    ],
    [
      'a folder of the migrations',
      () => join(sources.migrationsFolder, 'link'),
      () => join(root, 'linked'),
    ],
  ])('a link in the place of %s', async (_name, link, target) => {
    // What stands at the place moves to the target; where nothing does, the target is a new folder.
    await mkdir(link(), { recursive: true });
    await rename(link(), target());
    await symlink(target(), link(), 'junction');
    await expectRefused(`${link()} is neither`);
  });

  test.each<[string, () => string]>([
    ['an empty folder of the package', () => join(sources.postgresPackage, 'native/empty')],
    ['an entry of the package with nothing in it', () => join(sources.postgresPackage, 'dist')],
    ['an empty folder of the migrations', () => join(sources.migrationsFolder, 'empty')],
  ])('%s', async (_name, folder) => {
    await rm(folder(), { recursive: true, force: true });
    await mkdir(folder());
    await expectRefused(`the folder ${folder()} holds none`);
  });

  test('a stage folder that is not empty and has no mark, before it bundles', async () => {
    await rm(inStage(STAGE_MARK));
    await writeFiles(sources.repositoryRoot, { 'main.ts': 'const = 1;\n' });
    await expectRefused('is not a stage');
  });
});

describe('buildStage goes by its sources as it first read them', {
  timeout: TEST_LIMIT_MS,
}, () => {
  test('a library added to the package after that is not staged', async () => {
    const late = join(sources.postgresPackage, 'native/lib/late.dll');
    copies.beforeFirst = () => writeFile(late, peFile({ imports: ['VCOMP140.dll'] }));
    const report = await buildStage(sources, stage);
    expect(await readdir(inPackage('native/lib'))).toEqual(['ext.dll']);
    expect(report.files.map(({ path }) => path)).not.toContain(
      `${STAGED_PACKAGE}/native/lib/late.dll`,
    );
    // It was added all the same.
    expect((await stat(late)).size).toBeGreaterThan(0);
  });

  test('a file that has other bytes after that is told', async () => {
    copies.beforeFirst = () => changeByte(join(sources.postgresPackage, 'native/share/a.txt'));
    await expectNoWholeStage('native/share/a.txt has the sha256');
  });
});

/** Builds, and expects the reasons and a stage that does not look whole. */
async function expectNoWholeStage(...reasons: string[]): Promise<void> {
  const building = buildStage(sources, stage);
  for (const reason of reasons) {
    await expect(building).rejects.toThrow(reason);
  }
  expect(await readdir(stage)).not.toContain(STAGE_REPORT);
}

describe('buildStage reports no whole stage', { timeout: TEST_LIMIT_MS }, () => {
  const migration = `${STAGED_MIGRATIONS}/0000_x.sql`;
  const manifest = `${STAGED_PACKAGE}/${manifestPath(PACKAGE_PROGRAMS.postgres)}`;

  test.each<[string, () => Promise<void>, string]>([
    [
      'the bundle did not come',
      () => rm(inStage(BACKEND_BUNDLE)),
      'in 1: runtime/backend/backend.mjs is missing',
    ],
    [
      'the bundle has another byte',
      () => changeByte(inStage(BACKEND_BUNDLE)),
      'in 1: runtime/backend/backend.mjs has the sha256',
    ],
    [
      'a licence text has another byte',
      () => changeByte(inStage('licenses/node.txt')),
      'in 1: licenses/node.txt has the sha256',
    ],
    [
      'there is a file too many',
      () => writeFile(inStage('runtime/stray.txt'), 'stray'),
      'in 1: runtime/stray.txt was not meant to be there',
    ],
    [
      'there is an empty folder too many',
      () => mkdir(inStage('runtime/empty')),
      'in 1: runtime/empty was not meant to be there',
    ],
    [
      'there is a file too many at its top',
      () => writeFile(inStage('other.txt'), 'other'),
      'in 1: other.txt was not meant to be there',
    ],
    ['its mark is gone', () => rm(inStage(STAGE_MARK)), 'in 1: mythori-stage.txt is missing'],
    [
      'a folder stands in the place of a file',
      async () => {
        await rm(inPackage('native/share/a.txt'));
        await mkdir(inPackage('native/share/a.txt'));
      },
      `in 1: ${STAGED_PACKAGE}/native/share/a.txt is not a file`,
    ],
    [
      'a file stands in the place of a folder',
      async () => {
        await rm(inPackage('dist'), { recursive: true });
        await writeFile(inPackage('dist'), '');
      },
      `in 2: ${STAGED_PACKAGE}/dist is not a folder; ${STAGED_PACKAGE}/dist/index.js is missing`,
    ],
    [
      'a file of the package came out shorter',
      () => writeFile(inPackage('native/share/a.txt'), ''),
      `in 1: ${STAGED_PACKAGE}/native/share/a.txt has 0 bytes in place of 2`,
    ],
    [
      'a file of the package has another byte',
      () => changeByte(inPackage('native/share/a.txt')),
      `in 1: ${STAGED_PACKAGE}/native/share/a.txt has the sha256`,
    ],
    [
      'a Visual C++ library has another byte',
      () => changeByte(inPackage('native/bin/msvcp140.dll')),
      `in 1: ${STAGED_PACKAGE}/native/bin/msvcp140.dll has the sha256`,
    ],
    ['a migration did not come', () => rm(inStage(migration)), `in 1: ${migration} is missing`],
    [
      'a migration has another byte',
      () => changeByte(inStage(migration)),
      `in 1: ${migration} has the sha256`,
    ],
    [
      'a manifest has another byte',
      () => changeByte(inStage(manifest)),
      `in 1: ${manifest} has the sha256`,
    ],
  ])('when %s', async (_name, spoil, reason) => {
    copies.afterLast = spoil;
    await expectNoWholeStage(reason);
  });

  test('when much is wrong, and names the first five, sorted', async () => {
    const strays = ['s7', 's6', 's5', 's4', 's3', 's2', 's1'];
    copies.afterLast = () =>
      writeFiles(
        inStage('runtime/backend'),
        Object.fromEntries(strays.map((s) => [`${s}.txt`, s])),
      );
    const named = ['s1', 's2', 's3', 's4', 's5'].map(
      (stray) => `runtime/backend/${stray}.txt was not meant to be there`,
    );
    const building = buildStage(sources, stage);
    await expect(building).rejects.toHaveProperty(
      'message',
      `the stage is not what it was to hold, in 7: ${named.join('; ')}`,
    );
    expect(await readdir(stage)).not.toContain(STAGE_REPORT);
  });

  test('when something else has put a file in the place of its own', async () => {
    copies.beforeFirst = () => writeFile(inPackage('native/share/a.txt'), 'b\n');
    await expectNoWholeStage('EEXIST');
  });

  test('when a program is older than its manifest', async () => {
    const back = new Date(Date.now() - BACK_MS);
    copies.afterLast = () => utimes(inPackage(PACKAGE_PROGRAMS.pgCtl), back, back);
    await expectNoWholeStage('pg_ctl.exe is older than its manifest');
  });
});
