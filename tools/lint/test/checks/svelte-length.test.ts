import { expect, test } from 'vitest';
import { checkSvelteLength } from '../../src/checks/svelte-length.ts';
import type { Violation } from '../../src/types/repository.ts';
import { processorMs } from '../processor-time.ts';
import { repositoryOf } from '../repository-of.ts';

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
  // A '<!--' inside a script opens no comment that could hide the next script.
  'apps/web/src/lib/components/module-open.svelte': textOf([
    '<script module>',
    "  const open = '<!--';",
    '</script>',
    '<script lang="ts">',
    ...repeated(101, CODE),
    '</script>',
  ]),
  'apps/web/src/lib/components/less-than.svelte': textOf([
    '<p>a < b</p>',
    '<script>',
    ...repeated(101, CODE),
    '</script>',
  ]),
  // Svelte closes a script at '</script', whitespace, line breaks too, and '>'.
  'apps/web/src/lib/components/spaced.svelte': textOf([
    '<script>',
    ...repeated(101, CODE),
    '</script >',
  ]),
  'apps/web/src/lib/components/broken.svelte': textOf([
    '<script>',
    ...repeated(101, CODE),
    '</script',
    '>',
  ]),
  'apps/web/src/lib/components/spaced-then-closed.svelte': textOf([
    '<script>',
    ...repeated(101, CODE),
    '</script >',
    MARKUP,
    '<script module>',
    ...repeated(5, CODE),
    '</script>',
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
  // A tag inside a markup comment opens no script.
  'apps/web/src/lib/components/noted.svelte': textOf([
    '<!-- <script> is optional -->',
    '<script lang="ts">',
    ...repeated(100, CODE),
    '</script>',
    '<p>x</p>',
  ]),
  'apps/web/src/lib/components/old.svelte': textOf([
    '<!--',
    '<script lang="ts">',
    '  let old = 1;',
    '</script>',
    '-->',
    '<script>',
    ...repeated(100, CODE),
    '</script>',
  ]),
  'apps/web/src/lib/components/unclosed-comment.svelte': textOf([
    '<script>',
    ...repeated(3, CODE),
    '</script>',
    '<p>a</p>',
    '<!-- never closed <script>',
    '<p>b</p>',
  ]),
  // An element whose name begins with 'script' is no script.
  'apps/web/src/lib/components/panel.svelte': textOf([
    '<script-panel>',
    ...repeated(101, MARKUP),
    '</script-panel>',
    '<script>let a = 1;</script>',
  ]),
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
    {
      path: 'apps/web/src/lib/components/module-open.svelte',
      line: 4,
      message: scriptMessage(101),
    },
    { path: 'apps/web/src/lib/components/less-than.svelte', line: 2, message: scriptMessage(101) },
    { path: 'apps/web/src/lib/components/spaced.svelte', line: 1, message: scriptMessage(101) },
    { path: 'apps/web/src/lib/components/broken.svelte', line: 1, message: scriptMessage(101) },
    {
      path: 'apps/web/src/lib/components/spaced-then-closed.svelte',
      line: 1,
      message: scriptMessage(101),
    },
  ]);
});

// A line built to make the search scan it again from every tag. A pattern that took seconds on
// such a line fails this test; it does not hang the run. The limit is on the processor time of
// the test's own thread, not on the clock: a busy machine makes the thread wait for a processor,
// and the clock counted 205 ms for a search of 5 ms, while a search that runs away burns the
// processor on any machine. Measured alone, now and with the patterns that scanned again:
// comments and scripts in turn 4 to 5 ms and 297 ms, tags with an unclosed quote 1 to 2 ms and
// 5.1 s, tags without an end 1 to 2 ms and 7.2 s.
const HOSTILE_REPETITIONS = 20_000;
const SEARCH_LIMIT_MS = 100;

test.each([
  ['comments before one script', `${'<!-- c --> '.repeat(HOSTILE_REPETITIONS)}<script></script>`],
  [
    'commented tags before one script',
    `${'<!-- <script> --> '.repeat(HOSTILE_REPETITIONS)}<script></script>`,
  ],
  ['tags with an unclosed quote', '<script a="x '.repeat(HOSTILE_REPETITIONS)],
  ['tags without an end', '<script a b c '.repeat(HOSTILE_REPETITIONS)],
  ['comments and scripts in turn', '<!-- c --><script></script>'.repeat(HOSTILE_REPETITIONS)],
])('a line of %s is searched at once', (_, line) => {
  let violations: Violation[] = [];
  const searchMs = processorMs(() => {
    violations = checkSvelteLength(repositoryOf({ 'apps/web/src/lib/hostile.svelte': line }));
  });
  expect(violations).toEqual([]);
  expect(searchMs).toBeLessThan(SEARCH_LIMIT_MS);
});

// The proof that the measure sees a search that runs away, and counts in milliseconds. The
// pattern lets a plain character of an attribute be a '<', so every tag of the line starts a
// scan to the line's end: about 515 ms of processor time. By the clock of a busy machine that is
// many times longer, past the runner's own limit for a test.
const RUNAWAY_PATTERN = /<script\b(?:[^>"']|"[^"]*"|'[^']*')*>/;
const RUNAWAY_REPETITIONS = 5_000;
const RUNAWAY_TEST_TIMEOUT_MS = 120_000;

test('a search that scans a line again from every tag is over the limit', {
  timeout: RUNAWAY_TEST_TIMEOUT_MS,
}, () => {
  const line = '<script a b c '.repeat(RUNAWAY_REPETITIONS);
  const searchMs = processorMs(() => RUNAWAY_PATTERN.exec(line));
  expect(searchMs).toBeGreaterThan(SEARCH_LIMIT_MS);
});
