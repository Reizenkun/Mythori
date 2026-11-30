import { expect, test } from 'vitest';
import { checkSvelteLength } from '../../src/checks/svelte-length.ts';
import { repositoryOf } from './repository-of.ts';

function scriptMessage(count: number): string {
  return `A <script> block is at most 100 lines: this one has ${count}. Move state and logic into a .svelte.ts module.`;
}

function fileMessage(count: number): string {
  return `A .svelte file is at most 300 lines: this one has ${count}.`;
}

function repeated(count: number, line: string): string[] {
  return Array.from({ length: count }, () => line);
}

function textOf(lines: string[]): string {
  return `${lines.join('\n')}\n`;
}

const CODE = '  let count = 1;';
const MARKUP = '<p>{count}</p>';

const CAUGHT_FILES = {
  'apps/web/src/routes/work/+page.svelte': textOf([
    '<script lang="ts">',
    ...repeated(101, CODE),
    '</script>',
    MARKUP,
  ]),
  'apps/web/src/lib/components/table.svelte': textOf([
    '<script module>',
    ...repeated(3, CODE),
    '</script>',
    '',
    '<script lang="ts">',
    ...repeated(120, CODE),
    '</script>',
  ]),
  'apps/web/src/lib/components/typed.svelte': textOf([
    '<script',
    '  lang="ts"',
    '  generics="T extends Row<string>"',
    '>',
    ...repeated(101, CODE),
    '</script>',
  ]),
  'apps/web/src/lib/components/long.svelte': textOf([
    '<script>',
    ...repeated(5, CODE),
    '</script>',
    ...repeated(294, MARKUP),
  ]),
  'packages/shared/src/widget.svelte': textOf(repeated(301, MARKUP)),
  'apps/web/src/routes/+layout.svelte': textOf([
    '<script>',
    ...repeated(101, CODE),
    '</script>',
    ...repeated(198, MARKUP),
  ]),
};

const PASSING_FILES = {
  'apps/web/src/lib/components/full-script.svelte': textOf([
    '<script lang="ts">',
    ...repeated(100, CODE),
    '</script>',
  ]),
  'apps/web/src/lib/components/full-file.svelte': textOf(repeated(300, MARKUP)),
  'apps/web/src/lib/components/full-file-unbroken.svelte': repeated(300, MARKUP).join('\n'),
  'apps/web/src/lib/components/two-scripts.svelte': textOf([
    '<script module>',
    ...repeated(100, CODE),
    '</script>',
    '<script lang="ts">',
    ...repeated(100, CODE),
    '</script>',
    ...repeated(6, MARKUP),
  ]),
  'apps/web/src/lib/components/one-line.svelte': textOf(['<script>let a = 1;</script>', MARKUP]),
  'apps/web/src/lib/tools/state.svelte.ts': textOf(repeated(400, CODE)),
  'apps/web/src/lib/tools/page.ts': textOf(["const tag = '<script>';", ...repeated(150, CODE)]),
};

// An exact comparison proves both halves: each long script and each long file is reported, in
// the order the scripts and then the file appear, and nothing within the limits is.
test('a script over 100 lines and a .svelte file over 300 lines are reported', () => {
  const violations = checkSvelteLength(repositoryOf({ ...CAUGHT_FILES, ...PASSING_FILES }));
  expect(violations).toEqual([
    { path: 'apps/web/src/routes/work/+page.svelte', line: 1, message: scriptMessage(101) },
    { path: 'apps/web/src/lib/components/table.svelte', line: 7, message: scriptMessage(120) },
    { path: 'apps/web/src/lib/components/typed.svelte', line: 1, message: scriptMessage(101) },
    { path: 'apps/web/src/lib/components/long.svelte', message: fileMessage(301) },
    { path: 'packages/shared/src/widget.svelte', message: fileMessage(301) },
    { path: 'apps/web/src/routes/+layout.svelte', line: 1, message: scriptMessage(101) },
    { path: 'apps/web/src/routes/+layout.svelte', message: fileMessage(301) },
  ]);
});
