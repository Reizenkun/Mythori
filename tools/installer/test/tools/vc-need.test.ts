import { expect, test } from 'vitest';
import { vcLibrariesNeeded } from '../../src/tools/vc-need.ts';
import type { ProgramImports } from '../../src/types/stage.ts';

function file(linker: [number, number], ...imports: string[]): ProgramImports {
  return { linker, imports };
}

function libraries(imports: Record<string, string[]>): Map<string, ProgramImports> {
  const named = new Map<string, ProgramImports>();
  for (const [name, names] of Object.entries(imports)) {
    named.set(name, file([14, 44], ...names));
  }
  return named;
}

const REDIST = libraries({
  'concrt140.dll': ['msvcp140.dll', 'kernel32.dll'],
  'msvcp140.dll': ['vcruntime140.dll', 'vcruntime140_1.dll'],
  'vcruntime140.dll': ['kernel32.dll'],
  'vcruntime140_1.dll': ['vcruntime140.dll'],
});

test('files that import no Visual C++ library need none', () => {
  const need = vcLibrariesNeeded([file([14, 44], 'kernel32.dll'), file([14, 44])], REDIST);
  expect(need).toEqual({ names: [], missing: [], newestLinker: null });
});

test('a library a file imports is needed', () => {
  const need = vcLibrariesNeeded([file([14, 44], 'vcruntime140.dll')], REDIST);
  expect(need).toEqual({ names: ['vcruntime140.dll'], missing: [], newestLinker: [14, 44] });
});

test('what a needed library imports is needed too', () => {
  const need = vcLibrariesNeeded([file([14, 44], 'msvcp140.dll')], REDIST);
  expect(need.names).toEqual(['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']);
  expect(need.missing).toEqual([]);
});

test('imports between the libraries are followed through every level', () => {
  const chain = libraries({
    'concrt140.dll': ['msvcp140.dll'],
    'msvcp140.dll': ['vcruntime140.dll'],
    'vcruntime140.dll': [],
  });
  const need = vcLibrariesNeeded([file([14, 44], 'concrt140.dll')], chain);
  expect(need.names).toEqual(['concrt140.dll', 'msvcp140.dll', 'vcruntime140.dll']);
});

test('two libraries that import each other are each needed once', () => {
  const circle = libraries({
    'msvcp140.dll': ['vcruntime140.dll'],
    'vcruntime140.dll': ['msvcp140.dll'],
  });
  const need = vcLibrariesNeeded([file([14, 44], 'msvcp140.dll')], circle);
  expect(need.names).toEqual(['msvcp140.dll', 'vcruntime140.dll']);
});

test('a needed library that is not given is missing', () => {
  const need = vcLibrariesNeeded([file([14, 44], 'vcomp140.dll')], REDIST);
  expect(need.names).toEqual(['vcomp140.dll']);
  expect(need.missing).toEqual(['vcomp140.dll']);
});

test('a library that only another library needs is missing when it is not given', () => {
  const partial = libraries({ 'msvcp140.dll': ['vcruntime140_1.dll', 'vcruntime140.dll'] });
  const need = vcLibrariesNeeded([file([14, 44], 'msvcp140.dll')], partial);
  expect(need.names).toEqual(['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']);
  expect(need.missing).toEqual(['vcruntime140.dll', 'vcruntime140_1.dll']);
});

test('a library that Windows itself brings is never needed', () => {
  const windowsLibraries = ['kernel32.dll', 'ucrtbase.dll', 'api-ms-win-crt-runtime-l1-1-0.dll'];
  const files = [file([14, 44], ...windowsLibraries, 'vcruntime140.dll')];
  const need = vcLibrariesNeeded(files, libraries({ 'vcruntime140.dll': windowsLibraries }));
  expect(need.names).toEqual(['vcruntime140.dll']);
  expect(need.missing).toEqual([]);
});

test('the linker of a file that imports no Visual C++ library does not count', () => {
  const files = [file([15, 0], 'kernel32.dll'), file([14, 44], 'vcruntime140.dll')];
  expect(vcLibrariesNeeded(files, REDIST).newestLinker).toEqual([14, 44]);
  expect(vcLibrariesNeeded(files.toReversed(), REDIST).newestLinker).toEqual([14, 44]);
});

test.each<[string, [number, number], [number, number]]>([
  ['the minor number as a number', [14, 44], [14, 9]],
  ['the major number first', [15, 0], [14, 44]],
])('the newest linker is found by %s, in either order', (_name, newer, older) => {
  const files = [file(newer, 'vcruntime140.dll'), file(older, 'vcruntime140.dll')];
  expect(vcLibrariesNeeded(files, REDIST).newestLinker).toEqual(newer);
  expect(vcLibrariesNeeded(files.toReversed(), REDIST).newestLinker).toEqual(newer);
});

test('the names of many files are sorted, each once', () => {
  const files = [
    file([14, 44], 'vcruntime140_1.dll', 'kernel32.dll'),
    file([14, 44], 'vcruntime140.dll'),
    file([14, 44], 'msvcp140.dll', 'vcruntime140.dll'),
    file([14, 44], 'concrt140.dll'),
  ];
  const need = vcLibrariesNeeded(files, REDIST);
  expect(need.names).toEqual([
    'concrt140.dll',
    'msvcp140.dll',
    'vcruntime140.dll',
    'vcruntime140_1.dll',
  ]);
});
