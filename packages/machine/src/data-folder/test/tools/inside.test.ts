import { describe, expect, test } from 'vitest';
import { isSameOrInside } from '../../tools/inside.ts';

// Hostile paths stay far below this: both paths are read in one pass.
const HOSTILE_LIMIT_MS = 1000;
const HOSTILE_LENGTH = 200_000;

const WINDOWS_PARENT = String.raw`C:\P\runtime`;
const POSIX_PARENT = '/p/runtime';

const WINDOWS_ROWS = [
  { name: 'the same folder', folder: String.raw`C:\P\runtime`, parent: WINDOWS_PARENT, isIn: true },
  { name: 'a trailing separator', folder: 'C:\\P\\runtime\\', parent: WINDOWS_PARENT, isIn: true },
  {
    name: 'a folder inside',
    folder: String.raw`C:\P\runtime\x\y`,
    parent: WINDOWS_PARENT,
    isIn: true,
  },
  {
    name: 'another letter case',
    folder: String.raw`c:\p\RUNTIME\x`,
    parent: WINDOWS_PARENT,
    isIn: true,
  },
  { name: 'a longer name', folder: String.raw`C:\P\runtime2`, parent: WINDOWS_PARENT, isIn: false },
  {
    name: 'a name with dots',
    folder: String.raw`C:\P\runtime..x`,
    parent: WINDOWS_PARENT,
    isIn: false,
  },
  { name: 'the parent folder', folder: String.raw`C:\P`, parent: WINDOWS_PARENT, isIn: false },
  { name: 'another drive', folder: String.raw`D:\P\runtime`, parent: WINDOWS_PARENT, isIn: false },
  { name: 'the root', folder: 'C:\\', parent: String.raw`C:\P`, isIn: false },
  {
    name: "a name that begins with '..'",
    folder: String.raw`C:\P\..data`,
    parent: String.raw`C:\P`,
    isIn: true,
  },
];

const POSIX_ROWS = [
  { name: 'the same folder', folder: '/p/runtime', parent: POSIX_PARENT, isIn: true },
  { name: 'a trailing separator', folder: '/p/runtime/', parent: POSIX_PARENT, isIn: true },
  { name: 'a folder inside', folder: '/p/runtime/x/y', parent: POSIX_PARENT, isIn: true },
  { name: 'another letter case', folder: '/p/RUNTIME/x', parent: POSIX_PARENT, isIn: false },
  { name: 'a longer name', folder: '/p/runtime2', parent: POSIX_PARENT, isIn: false },
  { name: 'a name with dots', folder: '/p/runtime..x', parent: POSIX_PARENT, isIn: false },
  { name: 'the parent folder', folder: '/p', parent: POSIX_PARENT, isIn: false },
  { name: 'the root', folder: '/', parent: '/p', isIn: false },
  { name: "a name that begins with '..'", folder: '/p/..data', parent: '/p', isIn: true },
];

// The piece repeated up to the hostile length.
function filled(piece: string): string {
  return piece.repeat(Math.ceil(HOSTILE_LENGTH / piece.length));
}

const HOSTILE_WINDOWS_PATHS = [
  { name: 'separators', path: `C:${filled('\\')}` },
  { name: 'dots', path: `C:\\${filled('.')}` },
  { name: "'.' names", path: `C:${filled('\\.')}` },
  { name: "'..' names", path: `C:${filled('\\..')}` },
  { name: 'many names', path: `C:${filled('\\ab')}` },
];

describe('isSameOrInside on Windows', () => {
  test.each(WINDOWS_ROWS)('$name: $isIn', ({ folder, parent, isIn }) => {
    expect(isSameOrInside(folder, parent, 'win32')).toBe(isIn);
  });
});

describe('isSameOrInside elsewhere', () => {
  test.each(POSIX_ROWS)('$name: $isIn', ({ folder, parent, isIn }) => {
    expect(isSameOrInside(folder, parent, 'posix')).toBe(isIn);
  });
});

describe('isSameOrInside on hostile paths', () => {
  test.each(HOSTILE_WINDOWS_PATHS)('reads $name in under a second', ({ path }) => {
    const start = performance.now();
    isSameOrInside(path, WINDOWS_PARENT, 'win32');
    isSameOrInside(WINDOWS_PARENT, path, 'win32');
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(HOSTILE_LIMIT_MS);
  });

  test('reads slashes elsewhere in under a second', () => {
    const slashes = filled('/');
    const start = performance.now();
    isSameOrInside(slashes, POSIX_PARENT, 'posix');
    isSameOrInside(POSIX_PARENT, slashes, 'posix');
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(HOSTILE_LIMIT_MS);
  });
});
