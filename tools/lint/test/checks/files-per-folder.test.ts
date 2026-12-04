import { expect, test } from 'vitest';
import { checkFilesPerFolder } from '../../src/checks/files-per-folder.ts';
import type { Violation } from '../../src/types/repository.ts';
import { repositoryOf } from '../repository-of.ts';

const FOLDER = 'packages/data/src/queue';

function filesOf(folder: string, names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [`${folder}/${name}`, '']));
}

function namesOf(count: number, extension: string): string[] {
  return Array.from({ length: count }, (_, i) => `file-${i}${extension}`);
}

function violationsOf(files: Record<string, string>): Violation[] {
  return checkFilesPerFolder(repositoryOf(files));
}

test.each(['.ts', '.mts', '.cts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.svelte'])(
  'a folder of nine files is reported once, by its path, when one %s file is among them',
  (extension) => {
    const files = filesOf(FOLDER, [`claim${extension}`, ...namesOf(8, '.json')]);
    expect(violationsOf(files)).toEqual([
      {
        path: FOLDER,
        message:
          'A folder holds at most 8 files: this one holds 9. Group them into subfolders by purpose.',
      },
    ]);
  },
);

test.each([
  ['packages/shared/src/schemas', '.ts'],
  ['packages/data/src/queue/store', '.ts'],
  ['packages/machine/src/spawn/tools', '.ts'],
  ['apps/backend/src', '.ts'],
  ['apps/web/src/lib/components', '.svelte'],
  ['tools/lint/src/checks', '.ts'],
])('a folder of nine files is reported in every package: %s', (folder, extension) => {
  const violations = violationsOf(filesOf(folder, namesOf(9, extension)));
  expect(violations.map((violation) => violation.path)).toEqual([folder]);
});

test('a folder of eight files is not reported', () => {
  expect(violationsOf(filesOf(FOLDER, namesOf(8, '.ts')))).toEqual([]);
});

test('a dotfile does not count: eight files and a dotfile are not reported', () => {
  expect(violationsOf(filesOf(FOLDER, ['.gitignore', ...namesOf(8, '.ts')]))).toEqual([]);
});

test('a folder of nine files with no source file among them is not reported', () => {
  expect(violationsOf(filesOf(FOLDER, namesOf(9, '.json')))).toEqual([]);
});

test('a file counts for the folder that holds it directly, not for the folders above', () => {
  const files = {
    ...filesOf(FOLDER, ['index.ts']),
    ...filesOf(`${FOLDER}/store`, namesOf(9, '.ts')),
  };
  expect(violationsOf(files).map((violation) => violation.path)).toEqual([`${FOLDER}/store`]);
});
