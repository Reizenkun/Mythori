import { expect, test } from 'vitest';
import { importSpecifiers, resolveSpecifier } from '../src/imports.ts';
import type { ImportSpecifier } from '../src/types/imports.ts';

function at(specifier: string, line: number): ImportSpecifier {
  return { specifier, line };
}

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

// The line of a specifier is the line its text begins on, whatever stands between the tokens.
test.each([
  ["import { spawn } from /* reason */ '@mythori/machine';", [at('@mythori/machine', 1)]],
  [
    "import { spawn } from /* a */ /* b */\n\n  // c\n  '@mythori/machine';",
    [at('@mythori/machine', 4)],
  ],
  ["import(/* @vite-ignore */ '../settings/x.ts');", [at('../settings/x.ts', 1)]],
  ["import /* a */ ( /* b */\n  './x.ts' /* c */ );", [at('./x.ts', 2)]],
  [
    "import x from /* a * b */ './c.ts'; import y from /** d **/ './e.ts';",
    [at('./c.ts', 1), at('./e.ts', 1)],
  ],
  [`import(\`../settings/\${name}.svelte\`);`, [at(`../settings/\${name}.svelte`, 1)]],
  ["const data = require('../../../data/package.json');", [at('../../../data/package.json', 1)]],
  ["import fs = require('node:fs');", [at('node:fs', 1)]],
  ["const path = require.resolve('@mythori/machine');", [at('@mythori/machine', 1)]],
  [
    "const pages = import.meta.glob(['./a/*.ts', '!./a/skip.ts',\n  '../settings/**'], { eager: true });",
    [at('./a/*.ts', 1), at('./a/skip.ts', 1), at('../settings/**', 2)],
  ],
  ['const pages = import.meta.glob(/* c */ `./*.svelte`);', [at('./*.svelte', 1)]],
  ["const where = import.meta.resolve('../settings/x.ts');", [at('../settings/x.ts', 1)]],
  [
    "new Worker(new URL('../settings/tools/worker.ts', import.meta.url));",
    [at('../settings/tools/worker.ts', 1)],
  ],
  ['/// <reference types="@tauri-apps/api" />', [at('@tauri-apps/api', 1)]],
  ["const site = new URL('https://x.test/a', base);", []],
  ["requireAll('./x'); reimport('./y'); exports.from('q');", []],
  ['import(path); require(name); import.meta.glob(pattern);', []],
  ["createRequire(import.meta.url)('./x.cjs');", []],
])('the reader reads %j', (text, expected) => {
  expect(importSpecifiers(text)).toEqual(expected);
});

// A line comment runs to the end of its line. Read any shorter, a line of many '//' after a
// 'from' takes the reader seconds, and the time triples with each one more: 16 took 3 s, 18
// took 25 s. The count is kept low, so that a slow reader fails this test instead of hanging
// the run.
const LINE_COMMENTS = 16;
const READ_LIMIT_MS = 100;

test('a line of many line comments after a from is read at once', () => {
  const text = `// data comes from ${'// x '.repeat(LINE_COMMENTS)}\nconst a = 1;\n`;
  const start = performance.now();
  const specifiers = importSpecifiers(text);
  const elapsedMs = performance.now() - start;
  expect(specifiers).toEqual([]);
  expect(elapsedMs).toBeLessThan(READ_LIMIT_MS);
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
