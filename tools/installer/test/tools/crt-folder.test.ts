import { expect, test } from 'vitest';
import { newestCrtFolder } from '../../src/tools/crt-folder.ts';

const STUDIO = 'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community';
const OTHER_STUDIO = 'C:\\Program Files\\Microsoft Visual Studio\\18\\Professional';

function crtFolder(version: string, studio = STUDIO, libraries = 'Microsoft.VC143.CRT'): string {
  return `${studio}\\VC\\Redist\\MSVC\\${version}\\x64\\${libraries}`;
}

function lineOf(folder: string): string {
  return `${folder}\\vcruntime140.dll`;
}

const OLDER = crtFolder('14.9.1');
const NEWER = crtFolder('14.44.35112');
const NEWEST = crtFolder('14.50.1', OTHER_STUDIO, 'Microsoft.VC145.CRT');
const NON_LATIN = crtFolder('14.44.35112', 'D:\\жзи 가나다\\Visual Studio');

test.each<[string, string[], string]>([
  ['one line', [lineOf(NEWER)], NEWER],
  ["vswhere's own output, split on line feeds", `${lineOf(NEWER)}\r\n`.split('\n'), NEWER],
  ['the older of two toolsets first', [lineOf(OLDER), lineOf(NEWER)], NEWER],
  ['the newer of two toolsets first', [lineOf(NEWER), lineOf(OLDER)], NEWER],
  ['a newer toolset in another product', [lineOf(NEWER), lineOf(NEWEST)], NEWEST],
  [
    'one version in two products',
    [lineOf(NEWER), lineOf(crtFolder('14.44.35112', OTHER_STUDIO))],
    NEWER,
  ],
  ['a non-Latin folder of the product', [lineOf(NON_LATIN)], NON_LATIN],
  ['blank lines, and spaces around a line', ['', '   ', `  ${lineOf(NEWER)}  `, ''], NEWER],
  ['forward slashes', [lineOf(NEWER).replaceAll('\\', '/')], NEWER],
])('finds the folder: %s', (_name, lines, folder) => {
  expect(newestCrtFolder(lines)?.folder).toBe(folder);
});

test("gives the version's numbers", () => {
  expect(newestCrtFolder([lineOf(NEWER)])?.version).toEqual([14, 44, 35112]);
});

test.each<[string, string[]]>([
  ['a folder that is no version', [lineOf(crtFolder('v143'))]],
  ['a version with letters', [lineOf(crtFolder('14.44-pre'))]],
  ['a path not under MSVC', [lineOf(NEWER.replace('\\MSVC\\', '\\Other\\'))]],
  ['another platform', [lineOf(NEWER.replace('\\x64\\', '\\x86\\'))]],
  ['a path too short', ['x64\\Microsoft.VC143.CRT\\vcruntime140.dll']],
  ['no output', ''.split('\n')],
])('finds none: %s', (_name, lines) => {
  expect(newestCrtFolder(lines)).toBeNull();
});
