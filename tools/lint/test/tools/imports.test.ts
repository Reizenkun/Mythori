import { expect, test } from 'vitest';
import { importSpecifiers, resolveSpecifier } from '../../src/tools/imports.ts';
import type { ImportSpecifier } from '../../src/types/imports.ts';
import { processorMs } from '../processor-time.ts';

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
  ["import.meta.glob(['../[id]/components/*.svelte']);", [at('../[id]/components/*.svelte', 1)]],
  [
    "import.meta.glob(['./[id]/x.ts', '../settings/tools/*.ts']);",
    [at('./[id]/x.ts', 1), at('../settings/tools/*.ts', 1)],
  ],
  [
    "import.meta.glob([ // see [docs]\n  '../settings/tools/*.ts']);",
    [at('../settings/tools/*.ts', 2)],
  ],
  [
    "import.meta.glob(['./tools/[ab].ts', '../settings/x.ts']);",
    [at('./tools/[ab].ts', 1), at('../settings/x.ts', 1)],
  ],
  [
    `import.meta.glob([ /* a ] b */ './a.ts' /* c */ , // d\n  \`./b/\${n}.ts\`,\n]);`,
    [at('./a.ts', 1), at(`./b/\${n}.ts`, 2)],
  ],
  ["import.meta.glob('../[id]/x.ts', { query: '?raw' });", [at('../[id]/x.ts', 1)]],
  [
    "import.meta.glob(['./a.ts'], { import: 'default' }); const other = ['./not-a-glob.ts'];",
    [at('./a.ts', 1)],
  ],
  // A reference path and a file URL are read against the file, whatever they begin with.
  ['/// <reference path="details/types/x.d.ts" />', [at('./details/types/x.d.ts', 1)]],
  ["new URL('details/tools/worker.ts', import.meta.url);", [at('./details/tools/worker.ts', 1)]],
  [
    "new URL('/src/routes/settings/x.ts', import.meta.url); new URL('https://x.test/a', import.meta.url); new URL('../a.ts', import.meta.url);",
    [at('/src/routes/settings/x.ts', 1), at('https://x.test/a', 1), at('../a.ts', 1)],
  ],
  ['/// <reference types="vite/client" />', [at('vite/client', 1)]],
  ["import x from 'details/x.ts';", [at('details/x.ts', 1)]],
])('the reader reads %j', (text, expected) => {
  expect(importSpecifiers(text)).toEqual(expected);
});

// A line comment runs to the end of its line. Read any shorter, a line of many '//' after a
// 'from' takes the reader seconds, and the time triples with each one more: 16 took 3 s, 18
// took 25 s. The count is kept low, so that a slow reader fails this test instead of hanging
// the run. The limit is on the processor time of the test's own thread, as for the texts below.
const LINE_COMMENTS = 16;
const READ_LIMIT_MS = 100;

test('a line of many line comments after a from is read at once', () => {
  const text = `// data comes from ${'// x '.repeat(LINE_COMMENTS)}\nconst a = 1;\n`;
  let specifiers: ImportSpecifier[] | undefined;
  const readingMs = processorMs(() => {
    specifiers = importSpecifiers(text);
  });
  expect(specifiers).toEqual([]);
  expect(readingMs).toBeLessThan(READ_LIMIT_MS);
});

// Texts that made the reader scan on from every token to the end; each took seconds. The limit is
// on the processor time of the test's own thread, not on the clock, which also counts the wait
// for a processor on a busy machine. Measured alone, now and with the reader that scanned on:
// lines that end in import 230 ms and about 15 s, lines that end in from 70 ms and about 5.3 s,
// glob lists that never close 6 ms and about 3.3 s.
const HOSTILE_REPETITIONS = 16_000;
const HOSTILE_LIMIT_MS = 1000;
// By the clock of a busy machine the 230 ms took 10 to 15 s, and the runner fails a test that
// returns after its timeout.
const HOSTILE_TEST_TIMEOUT_MS = 120_000;

test.each([
  ['comment lines that each end in from', '// data comes from\n'.repeat(HOSTILE_REPETITIONS), 0],
  ['comment lines that each end in import', '// we import\n'.repeat(HOSTILE_REPETITIONS), 0],
  ['glob lists that never close', 'import.meta.glob([ '.repeat(HOSTILE_REPETITIONS), 0],
  [
    'a glob list with a comment line before every path',
    `import.meta.glob([\n${"  // see [docs]\n  './a.ts',\n".repeat(HOSTILE_REPETITIONS)}]);`,
    HOSTILE_REPETITIONS,
  ],
])('the reader reads %s at once', { timeout: HOSTILE_TEST_TIMEOUT_MS }, (_, text, count) => {
  let specifiers: ImportSpecifier[] = [];
  const readingMs = processorMs(() => {
    specifiers = importSpecifiers(text);
  });
  expect(specifiers).toHaveLength(count);
  expect(readingMs).toBeLessThan(HOSTILE_LIMIT_MS);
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
