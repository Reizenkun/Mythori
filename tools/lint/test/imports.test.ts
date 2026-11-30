import { expect, test } from 'vitest';
import { importSpecifiers, resolveSpecifier } from '../src/imports.ts';

const TEXT = [
  "import { claim } from './claim.ts';",
  'import type { Job } from "../types/job.ts";',
  'import {',
  '  renew,',
  '  release,',
  "} from './lease.ts';",
  "export { start } from './start.ts';",
  "export * from '@mythori/shared';",
  "import './app.css';",
  'async function load() {',
  "  return await import('./lazy.ts');",
  '}',
  "const letters = Array.from('abc');",
  '',
].join('\n');

test('the reader gives each specifier with its line, in all three forms', () => {
  expect(importSpecifiers(TEXT)).toEqual([
    { specifier: './claim.ts', line: 1 },
    { specifier: '../types/job.ts', line: 2 },
    { specifier: './lease.ts', line: 6 },
    { specifier: './start.ts', line: 7 },
    { specifier: '@mythori/shared', line: 8 },
    { specifier: './app.css', line: 9 },
    { specifier: './lazy.ts', line: 11 },
  ]);
});

test('the reader finds the imports in the script block of a .svelte file', () => {
  const component = [
    '<script lang="ts">',
    "  import Row from './components/row.svelte';",
    '</script>',
    '',
    '<Row />',
  ].join('\n');
  expect(importSpecifiers(component)).toEqual([{ specifier: './components/row.svelte', line: 2 }]);
});

test.each([
  ['./claim.ts', 'packages/data/src/queue/claim.ts'],
  ['../types/job.ts', 'packages/data/src/types/job.ts'],
  ['../../../machine/src/x.ts', 'packages/machine/src/x.ts'],
])('a relative specifier %s resolves to %s', (specifier, path) => {
  expect(resolveSpecifier('packages/data/src/queue/index.ts', specifier)).toBe(path);
});

test.each(['@mythori/shared', '$lib/tools/api.ts', 'node:fs', 'svelte'])(
  'a specifier %s that is not relative resolves to nothing',
  (specifier) => {
    expect(resolveSpecifier('packages/data/src/queue/index.ts', specifier)).toBeUndefined();
  },
);
