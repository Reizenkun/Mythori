import { describe, expect, test } from 'vitest';
import { importedId } from '../../tools/imported-id.ts';

const WORKSPACE = '0190a0f0-0000-7000-8000-000000000001';
const OTHER_WORKSPACE = '0190a0f0-0000-7000-8000-000000000002';

// Version 8 is the first digit of the third group; variant 10 makes the fourth begin with 8 to b.
const UUID_OF_VERSION_8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const ID = importedId(WORKSPACE, 'earlier/7', 'line', '港:1');

describe('importedId', () => {
  // Computed outside the program. The ids of rows already imported stand on it.
  test('stays what it was', () => {
    expect(ID).toBe('853e0d07-fc82-8a83-a181-425e6b08b408');
    expect(importedId(WORKSPACE, 'earlier/7', 'line', '港:1')).toBe(ID);
  });

  test.each([
    ['another workspace', importedId(OTHER_WORKSPACE, 'earlier/7', 'line', '港:1')],
    ['another mark', importedId(WORKSPACE, 'earlier/8', 'line', '港:1')],
    ['another kind of row', importedId(WORKSPACE, 'earlier/7', 'scene', '港:1')],
    ['another old key', importedId(WORKSPACE, 'earlier/7', 'line', '港:2')],
    [
      'a character moved from the key to the kind',
      importedId(WORKSPACE, 'earlier/7', 'line港', ':1'),
    ],
  ])('differs for %s', (_, other) => {
    expect(other).not.toBe(ID);
  });

  // Enough keys for each of the bits it sets to come out of the hash both ways.
  test('is a UUID of version 8 and variant 10 for any key', () => {
    const ids = Array.from({ length: 200 }, (_, index) =>
      importedId(WORKSPACE, 'earlier/7', 'version', String(index)),
    );
    const others = ids.filter((id) => !UUID_OF_VERSION_8.test(id));
    expect(others).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
