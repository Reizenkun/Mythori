import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { readArguments } from '../../src/tools/arguments.ts';

const BASE = resolve('/work');
const FROM = ['--from', 'old/app.db'];
const FILE = resolve(BASE, 'old/app.db');
const PROJECT = ['--project', 'p1'];

describe('readArguments', () => {
  test('takes the list of a file', () => {
    expect(readArguments([...FROM, '--list'], BASE)).toEqual({ kind: 'list', file: FILE });
  });

  test.each([
    ['--data-folder', 'existing'],
    ['--new-data-folder', 'new'],
  ])('takes the projects and %s, a relative path from the base folder', (option, kind) => {
    const args = [...FROM, ...PROJECT, '--project', 'p2', option, 'data'];
    expect(readArguments(args, BASE)).toEqual({
      kind: 'import',
      file: FILE,
      projectIds: ['p1', 'p2'],
      folder: { kind, path: resolve(BASE, 'data') },
      rulesFile: null,
    });
  });

  test('takes a file of rules beside one project, its path from the base folder', () => {
    const args = [...FROM, ...PROJECT, '--data-folder', 'data', '--rules', 'rules.json'];
    expect(readArguments(args, BASE)).toMatchObject({
      kind: 'import',
      projectIds: ['p1'],
      rulesFile: resolve(BASE, 'rules.json'),
    });
  });

  test.each<[string, string[], string]>([
    ['no file', [...PROJECT, '--data-folder', 'd'], '--from'],
    ['an empty file', ['--from', '', '--list'], '--from'],
    ['no project', [...FROM, '--data-folder', 'd'], '--project'],
    ['an empty project', [...FROM, '--project', '', '--data-folder', 'd'], '--project'],
    ['no data folder', [...FROM, ...PROJECT], '--data-folder'],
    ['an empty data folder', [...FROM, ...PROJECT, '--data-folder', ''], 'data folder is empty'],
    [
      'both data folders',
      [...FROM, ...PROJECT, '--data-folder', 'd', '--new-data-folder', 'n'],
      'not both',
    ],
    ['a project beside the list', [...FROM, '--list', ...PROJECT], '--list'],
    ['a data folder beside the list', [...FROM, '--list', '--data-folder', 'd'], '--list'],
    ['a file of rules beside the list', [...FROM, '--list', '--rules', 'r.json'], '--list'],
    ['a file of rules alone', ['--rules', 'r.json'], '--from'],
    [
      'a file of rules beside two projects',
      [...FROM, ...PROJECT, '--project', 'p2', '--data-folder', 'd', '--rules', 'r.json'],
      '--rules',
    ],
    [
      'an empty file of rules',
      [...FROM, ...PROJECT, '--data-folder', 'd', '--rules', ''],
      '--rules is empty',
    ],
    ['an unknown option', [...FROM, '--force'], '--force'],
    ['a word that is no option', [...FROM, '--list', 'more'], 'more'],
  ])('refuses %s, and names it', (_, args, named) => {
    const read = readArguments(args, BASE);
    expect(read.kind).toBe('wrong');
    expect(read.kind === 'wrong' ? read.reason : '').toContain(named);
  });
});
