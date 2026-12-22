import { readFile } from 'node:fs/promises';
import { describe, expect, test } from 'vitest';
import { peManifest } from '../../src/tools/pe-manifest.ts';
import { PE_PLACES, peFile, RESOURCE_PLACES } from '../pe-file.ts';

// Its letters outside ASCII show that a size in characters is not one in bytes.
const TEXT = '<assembly><description>жзи 가나다</description></assembly>';
const FOLDER_BIT = 0x8000_0000;
const TEXT_BYTES = Buffer.byteLength(TEXT);
/** The size of the one section in a 64-bit file with the manifest and nothing else. */
const RAW_SIZE = new DataView(peFile({ manifest: TEXT }).buffer).getUint32(
  PE_PLACES.sectionRawSize,
  true,
);
/** Where in that section the manifest's text begins: it is the last of it. */
const HEAD = RAW_SIZE - TEXT_BYTES;

function changed(file: Uint8Array, change: (view: DataView) => void): Uint8Array {
  change(new DataView(file.buffer, file.byteOffset, file.byteLength));
  return file;
}

/** A 64-bit file with a manifest and one changed number of four bytes. */
function withNumber(place: number, value: number): Uint8Array {
  const file = peFile({ manifest: TEXT });
  new DataView(file.buffer).setUint32(place, value, true);
  return file;
}

function withCount(place: number, count: number): Uint8Array {
  const file = peFile({ manifest: TEXT });
  new DataView(file.buffer).setUint16(place, count, true);
  return file;
}

describe('peManifest', () => {
  test.each([64, 32] as const)('gives the manifest of a %i-bit file', (bits) => {
    expect(peManifest(peFile({ manifest: TEXT, bits }))).toBe(TEXT);
  });

  test.each([
    ['larger than what the file holds', RAW_SIZE + 0x100],
    ['0, which stands for the raw size', 0],
  ])('gives the manifest of a section whose virtual size is %s', (_name, virtualSize) => {
    expect(peManifest(withNumber(PE_PLACES.sectionVirtualSize, virtualSize))).toBe(TEXT);
  });

  test.each([64, 32] as const)('gives the manifest of a %i-bit file with 96 sections', (bits) => {
    expect(peManifest(peFile({ manifest: TEXT, emptySectionsBefore: 95, bits }))).toBe(TEXT);
  });

  test('gives the manifest of a file that imports libraries too', () => {
    const imports = ['KERNEL32.dll'];
    expect(peManifest(peFile({ manifest: TEXT, imports, delayImports: imports }))).toBe(TEXT);
  });

  test('gives it without its byte order mark', () => {
    expect(peManifest(peFile({ manifest: `\uFEFF${TEXT}` }))).toBe(TEXT);
  });

  test('reads a file that lies inside a larger buffer', () => {
    const file = peFile({ manifest: TEXT });
    const larger = new Uint8Array(file.length + 7);
    larger.set(file, 7);
    expect(peManifest(larger.subarray(7))).toBe(TEXT);
  });

  test.each<[string, Uint8Array]>([
    ['no resources', peFile({ imports: ['KERNEL32.dll'] })],
    ['no directory for resources', peFile({ manifest: TEXT, directories: 2 })],
    ['a resource of another type with the same text', peFile({ manifest: TEXT, manifestType: 16 })],
  ])('gives null for a file with %s', (_name, file) => {
    expect(peManifest(file)).toBeNull();
  });

  test.skipIf(process.platform !== 'win32')("reads the running Node's", async () => {
    expect(peManifest(await readFile(process.execPath))).toContain('requestedExecutionLevel');
  });
});

// A folder's header is 16 bytes and each entry after it 8: a raw size of 8 cuts the first folder's
// header, and one of 20 its entry.
describe('peManifest refuses', () => {
  test.each<[string, Uint8Array, string]>([
    ['an empty file', new Uint8Array(0), 'it ends before'],
    ['text', new TextEncoder().encode('a line of text'), 'it does not begin with MZ'],
    [
      'another signature than PE',
      withNumber(PE_PLACES.signature, 0x4650),
      'there is no PE signature',
    ],
    ['another magic', peFile({ manifest: TEXT, magic: 0x107 }), 'the unknown magic 263'],
    [
      'resources in no section',
      withNumber(PE_PLACES.resourceDirectory, 1),
      'the address 1 lies in no section',
    ],
    [
      'a count of entries that runs past the end',
      withCount(RESOURCE_PLACES.typeCount, 0xffff),
      'its resources run past the part of their section that the file holds',
    ],
    [
      'an empty folder of the manifest',
      withCount(RESOURCE_PLACES.nameCount, 0),
      'a folder of its manifest is empty',
    ],
    [
      'a manifest one level too high',
      withNumber(RESOURCE_PLACES.nameTarget, 0),
      'its manifest lies too high',
    ],
    [
      'a manifest one level too deep',
      withNumber(RESOURCE_PLACES.languageTarget, FOLDER_BIT),
      'its manifest lies too deep',
    ],
    [
      'a manifest over a mebibyte',
      withNumber(RESOURCE_PLACES.dataSize, 1_048_577),
      'its manifest has 1048577 bytes',
    ],
    [
      'a manifest that runs past the end',
      withNumber(RESOURCE_PLACES.dataSize, 1_048_576),
      'its manifest runs past the part of its section that the file holds',
    ],
    [
      'a manifest in no section',
      withNumber(RESOURCE_PLACES.dataAddress, 1),
      'the address 1 lies in no section',
    ],
    [
      'a manifest past what the file holds of the section',
      withNumber(PE_PLACES.sectionRawSize, HEAD),
      'lies in a part of a section that the file does not hold',
    ],
    [
      'a manifest past the virtual size, though the file holds it',
      withNumber(PE_PLACES.sectionVirtualSize, HEAD),
      'lies in no section',
    ],
    [
      'a manifest whose last byte the file does not hold',
      withNumber(PE_PLACES.sectionRawSize, RAW_SIZE - 1),
      'its manifest runs past the part of its section',
    ],
    [
      'a manifest cut by the virtual size',
      withNumber(PE_PLACES.sectionVirtualSize, HEAD + 4),
      'its manifest runs past the part of its section',
    ],
    [
      'a folder cut in its header',
      changed(withCount(RESOURCE_PLACES.typeCount, 0), (view) => {
        view.setUint32(PE_PLACES.sectionRawSize, 8, true);
      }),
      'its resources run past the part of their section',
    ],
    [
      'a folder cut in its entries',
      changed(peFile({ manifest: TEXT, manifestType: 16 }), (view) => {
        view.setUint32(PE_PLACES.sectionRawSize, 20, true);
      }),
      'its resources run past the part of their section',
    ],
    [
      'a data entry cut short',
      withNumber(PE_PLACES.sectionRawSize, HEAD - 4),
      'its resources run past the part of their section',
    ],
    ['more than 96 sections', withCount(PE_PLACES.sectionCount, 97), 'it has 97 sections'],
    [
      'more than 96 sections in a file without resources',
      changed(peFile({ imports: ['KERNEL32.dll'] }), (view) => {
        view.setUint16(PE_PLACES.sectionCount, 97, true);
      }),
      'it has 97 sections',
    ],
    [
      'a manifest past the end of the file, inside what its section claims',
      changed(peFile({ manifest: TEXT }), (view) => {
        view.setUint32(PE_PLACES.sectionRawSize, RAW_SIZE + 100, true);
        view.setUint32(PE_PLACES.sectionVirtualSize, RAW_SIZE + 100, true);
        view.setUint32(RESOURCE_PLACES.dataSize, TEXT_BYTES + 1, true);
      }),
      'it ends before its manifest does',
    ],
  ])('%s', (_name, file, reason) => {
    expect(() => peManifest(file)).toThrow(/^not a program file: /);
    expect(() => peManifest(file)).toThrow(reason);
  });
});
