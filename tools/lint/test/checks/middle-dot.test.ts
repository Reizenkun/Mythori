import { expect, test } from 'vitest';
import { checkMiddleDot } from '../../src/checks/middle-dot.ts';
import { repositoryOf } from './repository-of.ts';

const MESSAGE =
  'The interface does not join parts with "·" or "•": use a line break, separate elements or a comma.';

function textOf(...lines: string[]): string {
  return `${lines.join('\n')}\n`;
}

const FILES = {
  'apps/web/src/routes/work/+page.svelte': textOf(
    '<script lang="ts">',
    "  const label = 'a · b';",
    '  // g · h',
    '</script>',
    '',
    '<!-- e · f -->',
    '<!--',
    '  a note · on the page',
    '-->',
    '<p>3 scenes · 120 lines</p>',
  ),
  'apps/web/src/lib/components/badge.svelte': textOf(
    '<span class="badge">new</span>',
    '',
    '<style>',
    '  .badge::before {',
    "    content: '·';",
    '  }',
    '</style>',
  ),
  'apps/web/src/lib/components/list.svelte': textOf('<ul>', '  <li>• first</li>', '</ul>'),
  'apps/web/src/lib/tools/format.ts': textOf(
    'export function joined(a: string, b: string): string {',
    `  return \`\${a} · \${b}\`;`,
    '}',
    "const link = 'https://x.test'; const label = 'a · b';",
    "const pages = import.meta.glob('./*.svelte');",
    "const label = 'c · d';",
    "const label = 'e · f'; // why",
    "const list = 'g • h';",
    '// a · b',
    'const x = 1; // a · b',
    '/* c · d */',
    '// i • j',
    '/**',
    ' * a · b',
    ' */',
  ),
  'apps/web/src/lib/tools/locales/en.json': textOf('{', '  "summary": "a // b · c"', '}'),
  'apps/web/src/app.html': textOf(
    '<!doctype html>',
    '<html>',
    '  <head>',
    '    <title>Mythori · work</title>',
    '  </head>',
    '</html>',
  ),
  'apps/web/src/app.css': textOf('/* · */', '.dot::before {', '  content: "·";', '}'),
  'apps/web/src/lib/test/format.test.ts': textOf("expect(text).toBe('a · b');"),
  'packages/shared/src/label.ts': textOf("export const label = 'a · b';"),
  'apps/web/vite.config.ts': textOf("export const label = 'a · b';"),
  'apps/web/src/lib/tools/notes.txt': textOf('a · b'),
};

function violationAt(path: string, line: number): { path: string; line: number; message: string } {
  return { path, line, message: MESSAGE };
}

// An exact comparison proves both halves: each line of the interface with a sign outside a
// comment is reported once, and no comment, file outside the interface or unread file is.
test('a "·" or "•" outside a comment in the interface is reported at its line', () => {
  const violations = checkMiddleDot(repositoryOf(FILES));
  expect(violations).toEqual([
    violationAt('apps/web/src/routes/work/+page.svelte', 2),
    violationAt('apps/web/src/routes/work/+page.svelte', 10),
    violationAt('apps/web/src/lib/components/badge.svelte', 5),
    violationAt('apps/web/src/lib/components/list.svelte', 2),
    violationAt('apps/web/src/lib/tools/format.ts', 2),
    violationAt('apps/web/src/lib/tools/format.ts', 4),
    violationAt('apps/web/src/lib/tools/format.ts', 6),
    violationAt('apps/web/src/lib/tools/format.ts', 7),
    violationAt('apps/web/src/lib/tools/format.ts', 8),
    violationAt('apps/web/src/lib/tools/locales/en.json', 2),
    violationAt('apps/web/src/app.html', 4),
    violationAt('apps/web/src/app.css', 3),
    violationAt('apps/web/src/lib/test/format.test.ts', 1),
  ]);
});
