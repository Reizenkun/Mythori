import { readdir, readFile } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { describe, expect, test } from 'vitest';
import { PACKAGE_PROGRAMS } from '../../src/tools/layout.ts';
import { peImports } from '../../src/tools/pe-imports.ts';
import { VC_LIBRARY_PREFIXES } from '../../src/tools/vc-need.ts';
import { PE_PLACES, peFile } from '../pe-file.ts';

const POSTGRES_PACKAGE = '@embedded-postgres/windows-x64';
const PACKAGE_OWNER = new URL('../../../../packages/data/package.json', import.meta.url);
// The package's programs and libraries, over a hundred megabytes, are read from the disk.
const REAL_FILES_LIMIT_MS = 120_000;

function changed(file: Uint8Array, change: (view: DataView) => void): Uint8Array {
  change(new DataView(file.buffer, file.byteOffset, file.byteLength));
  return file;
}

function postgresPackageFolder(): string {
  const manifest = findPackageJSON(POSTGRES_PACKAGE, PACKAGE_OWNER);
  if (manifest === undefined) {
    throw new Error(`${POSTGRES_PACKAGE} is not installed`);
  }
  return dirname(manifest);
}

function isVcLibrary(name: string): boolean {
  return VC_LIBRARY_PREFIXES.some((prefix) => name.startsWith(prefix));
}

describe('peImports on a made file', () => {
  test('gives the imported names in lower case and in order, and the linker', () => {
    const file = peFile({ linker: [14, 44], imports: ['KERNEL32.dll', 'VCRUNTIME140.dll'] });
    expect(peImports(file)).toEqual({
      linker: [14, 44],
      imports: ['kernel32.dll', 'vcruntime140.dll'],
    });
  });

  test('gives a delay-loaded name beside an imported one', () => {
    const file = peFile({ imports: ['KERNEL32.dll'], delayImports: ['MSVCP140.dll'] });
    expect(peImports(file).imports).toEqual(['kernel32.dll', 'msvcp140.dll']);
  });

  test('gives a name of both tables once', () => {
    const file = peFile({ imports: ['MSVCP140.dll'], delayImports: ['msvcp140.dll'] });
    expect(peImports(file).imports).toEqual(['msvcp140.dll']);
  });

  test('gives no name for a file without an import directory', () => {
    expect(peImports(peFile()).imports).toEqual([]);
  });

  test('takes no directory beyond the count the header gives', () => {
    const file = peFile({ imports: ['KERNEL32.dll'], directories: 1 });
    expect(peImports(file).imports).toEqual([]);
  });

  test("keeps the linker's minor number whole", () => {
    expect(peImports(peFile({ linker: [14, 9] })).linker).toEqual([14, 9]);
  });

  test('reads a file that lies inside a larger buffer', () => {
    const file = peFile({ imports: ['KERNEL32.dll'] });
    const larger = new Uint8Array(file.length + 7);
    larger.set(file, 7);
    expect(peImports(larger.subarray(7)).imports).toEqual(['kernel32.dll']);
  });
});

describe('peImports refuses', () => {
  const imported = () => peFile({ imports: ['KERNEL32.dll'] });

  test.each<[string, () => Uint8Array, string]>([
    ['an empty file', () => new Uint8Array(0), 'it ends before'],
    ['text', () => new TextEncoder().encode('a line of text'), 'it does not begin with MZ'],
    [
      'a header offset past the end',
      () => changed(imported(), (view) => view.setUint32(0x3c, view.byteLength, true)),
      'it ends before',
    ],
    [
      'another signature than PE',
      () => changed(imported(), (view) => view.setUint8(PE_PLACES.signature + 1, 0x46)),
      'there is no PE signature',
    ],
    ['a 32-bit program', () => peFile({ magic: 0x10b }), 'not a 64-bit program file'],
    [
      'a file cut off inside its section table',
      () => imported().slice(0, PE_PLACES.sectionTable + 10),
      'it ends before',
    ],
    [
      'an import table in no section',
      () => changed(imported(), (view) => view.setUint32(PE_PLACES.importDirectory, 1, true)),
      'the address 1 lies in no section',
    ],
    [
      'a name with no end',
      () => peFile({ delayImports: ['MSVCP140.dll'] }).slice(0, -1),
      'has no end',
    ],
    [
      'an import table with no end',
      () => imported().slice(0, -PE_PLACES.importRowSize),
      'it ends before',
    ],
  ])('%s', (_name, file, reason) => {
    expect(() => peImports(file())).toThrow(/^not a program file: /);
    expect(() => peImports(file())).toThrow(reason);
  });
});

describe.skipIf(process.platform !== 'win32')(
  'peImports on real files',
  { timeout: REAL_FILES_LIMIT_MS },
  () => {
    test('the running Node needs Windows itself and no Visual C++ library', async () => {
      const { imports } = peImports(await readFile(process.execPath));
      expect(imports).toContain('kernel32.dll');
      expect(imports.filter(isVcLibrary)).toEqual([]);
    });

    test("PostgreSQL's server needs a Visual C++ library", async () => {
      const program = join(postgresPackageFolder(), PACKAGE_PROGRAMS.postgres);
      const { linker, imports } = peImports(await readFile(program));
      expect(imports).toContain('vcruntime140.dll');
      expect(linker[0]).toBe(14);
    });

    test('every program and library of the PostgreSQL package is read', async () => {
      const packageFolder = postgresPackageFolder();
      const entries = await readdir(join(packageFolder, 'native'), {
        recursive: true,
        withFileTypes: true,
      });
      const importsByPath = new Map<string, readonly string[]>();
      for (const entry of entries) {
        if (entry.isFile() && /\.(?:exe|dll)$/i.test(entry.name)) {
          const path = join(entry.parentPath, entry.name);
          const name = relative(packageFolder, path).replaceAll('\\', '/');
          importsByPath.set(name, peImports(await readFile(path)).imports);
        }
      }
      expect(importsByPath.size).toBeGreaterThan(100);
      expect([...importsByPath.keys()]).toEqual(
        expect.arrayContaining(Object.values(PACKAGE_PROGRAMS)),
      );
      const unicodeLibraries = [...importsByPath].filter(([path]) =>
        basename(path).startsWith('icuuc'),
      );
      expect(unicodeLibraries).not.toEqual([]);
      for (const [, imports] of unicodeLibraries) {
        expect(imports).toContainEqual(expect.stringMatching(/^msvcp/));
      }
    });
  },
);
