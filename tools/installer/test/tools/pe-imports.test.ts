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
const IMPORTED_NAME = 'KERNEL32.dll';
// In a made file with one delay-loaded name: its row and the row that ends the table.
const DELAY_TABLE_SIZE = 64;

function changed(file: Uint8Array, change: (view: DataView) => void): Uint8Array {
  change(new DataView(file.buffer, file.byteOffset, file.byteLength));
  return file;
}

function withSizes(file: Uint8Array, sizes: { virtual?: number; raw?: number }): Uint8Array {
  return changed(file, (view) => {
    if (sizes.virtual !== undefined) {
      view.setUint32(PE_PLACES.sectionVirtualSize, sizes.virtual, true);
    }
    if (sizes.raw !== undefined) {
      view.setUint32(PE_PLACES.sectionRawSize, sizes.raw, true);
    }
  });
}

function manyNames(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `library${index}.dll`);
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

  test('reads a name of a section that is larger in memory than in the file', () => {
    const file = changed(peFile({ imports: ['KERNEL32.dll'] }), (view) => {
      const rawSize = view.getUint32(PE_PLACES.sectionRawSize, true);
      view.setUint32(PE_PLACES.sectionVirtualSize, rawSize + 0x100, true);
    });
    expect(peImports(file).imports).toEqual(['kernel32.dll']);
  });

  test('takes the size in the file for a section that gives none in memory', () => {
    const file = withSizes(peFile({ imports: ['KERNEL32.dll'] }), { virtual: 0 });
    expect(peImports(file).imports).toEqual(['kernel32.dll']);
  });

  test('reads a file with 96 sections', () => {
    const file = peFile({ imports: ['KERNEL32.dll'], emptySectionsBefore: 95 });
    expect(peImports(file).imports).toEqual(['kernel32.dll']);
  });

  test('reads a name of 256 bytes whole', () => {
    const name = 'a'.repeat(256);
    expect(peImports(peFile({ imports: [name] })).imports).toEqual([name]);
  });

  test.each(['imports', 'delayImports'] as const)('reads 4096 libraries in %s', (table) => {
    const names = manyNames(4096);
    expect(peImports(peFile({ [table]: names })).imports).toEqual(names);
  });
});

describe('peImports refuses', () => {
  const imported = () => peFile({ imports: [IMPORTED_NAME] });
  const delayed = () => peFile({ delayImports: ['MSVCP140.dll'] });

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
    [
      'a name that begins in the part of a section that the file does not hold',
      () => withSizes(delayed(), { raw: DELAY_TABLE_SIZE }),
      'does not hold',
    ],
    [
      'a table that begins in the part of a section that the file does not hold',
      () => withSizes(imported(), { raw: 4 }),
      'does not hold',
    ],
    [
      'a table whose second row runs past the part that the file holds',
      () =>
        withSizes(imported(), {
          raw: IMPORTED_NAME.length + 1 + PE_PLACES.importRowSize + 10,
        }),
      'runs past the part',
    ],
    [
      'a name whose end lies past the part that the file holds',
      () => withSizes(delayed(), { raw: DELAY_TABLE_SIZE + 3 }),
      'has no end in the part',
    ],
    [
      'a name past the size in memory, though the file has bytes there',
      () => withSizes(delayed(), { virtual: DELAY_TABLE_SIZE }),
      'lies in no section',
    ],
    [
      'more than 96 sections',
      () => changed(imported(), (view) => view.setUint16(PE_PLACES.sectionCount, 97, true)),
      'it has 97 sections',
    ],
    [
      'a name of 257 bytes',
      () => peFile({ imports: ['a'.repeat(257)] }),
      'has no end within 256 bytes',
    ],
    [
      'more than 4096 imported libraries',
      () => peFile({ imports: manyNames(4097) }),
      'more than 4096 rows',
    ],
    [
      'more than 4096 delay-loaded libraries',
      () => peFile({ delayImports: manyNames(4097) }),
      'more than 4096 rows',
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
