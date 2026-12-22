import { expect, test } from 'vitest';
import { checkMiddleDot } from '../../src/checks/middle-dot.ts';
import { repositoryOf } from '../repository-of.ts';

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
    '<p>3 scenes &middot; 120 lines</p>',
    '<p title="a &bull; b">x</p>',
    '<p>a &#183; b</p>',
    '<p>a &#xB7; b &#8226; c &#x2022; d</p>',
    '<p>a &centerdot; b &CenterDot; c &bullet; d</p>',
    '<p>a &middot b &#0183 c</p>',
    '<p>&#1830; &#xB70; &bullseye; &Middot;</p>',
    '<!-- a &middot; b -->',
    '{/* a · b */ label}',
  ),
  'apps/web/src/lib/components/badge.svelte': textOf(
    '<span class="badge">new</span>',
    '',
    '<style>',
    '  .badge::before {',
    "    content: '·';",
    "    content: '\\b7';",
    '  }',
    "  a { background: url(//x.test/a.png); content: '·'; }",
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
    "const first = 'a \\u00B7 b';",
    "const second = 'a \\u2022 b';",
    "const third = 'a \\xb7 b';",
    'const fourth = `a \\u{B7} b \\u{002022} c`;',
    '// a \\u00B7 b',
    "const bell = '\\b7';",
    'call(/* a · b */ x);',
    "const roots = import.meta.glob('/*.svelte');",
    "const label = 'h · i';",
    "const sets = import.meta.glob('{a,b}/*.ts');",
    "const label = 'j · k';",
  ),
  'apps/web/src/lib/tools/locales/en.json': textOf(
    '{',
    '  "summary": "a // b · c",',
    '  "title": "a \\u00B7 b"',
    '}',
  ),
  'apps/web/locales/ru.json': textOf(
    '{',
    '  "src/routes/work/+page.svelte": {',
    '    "Scenes and lines": "Сцены · строки",',
    '    "Title": "a \\u2022 b",',
    '    "a • b": "Сцены, строки",',
    '    "Interface language": "Язык интерфейса"',
    '  }',
    '}',
  ),
  'apps/web/src/app.html': textOf(
    '<!doctype html>',
    '<html>',
    '  <head>',
    '    <title>Mythori · work</title>',
    '  </head>',
    '</html>',
  ),
  'apps/web/src/app.css': textOf(
    '/* · */',
    '.dot::before {',
    '  content: "·";',
    '}',
    '.escaped::before {',
    '  content: "\\B7";',
    '  content: "\\0000b7 \\2022";',
    // Six digits end an escape whatever follows; a shorter escape ends where its digits end.
    '  content: "a\\0000b7b";',
    '  content: "\\002022a";',
    '  content: "\\b70";',
    '  content: "\\00000b7";',
    '  content: "\\b7 b";',
    '}',
  ),
  'apps/web/src/lib/test/format.test.ts': textOf(
    "expect(text).toBe('a · b');",
    "expect(text).toBe('a \\u00B7 b');",
    "expect(html).toContain('&middot;');",
  ),
  'packages/shared/src/label.ts': textOf(
    "export const label = 'a · b';",
    "export const escaped = 'a \\u00B7 b';",
  ),
  'apps/web/vite.config.ts': textOf("export const label = 'a · b';"),
  'apps/web/yapyak.config.ts': textOf("export const label = 'a · b';"),
  'apps/web/src/lib/tools/notes.txt': textOf('a · b'),
  'apps/web/src/lib/tools/load.mts': textOf("export const label = 'a · b';"),
  'apps/web/src/lib/components/mark.svg': textOf(
    '<svg xmlns="http://www.w3.org/2000/svg">',
    '  <text>a · b</text>',
    '</svg>',
  ),
  // A file of the interface's tests, a helper too, is read for the sign itself only.
  'apps/web/src/lib/test/setup.ts': textOf(
    "export const expected = 'a \\u00B7 b';",
    "export const shown = 'a · b';",
  ),
  'apps/web/src/routes/work/test/helpers/render.ts': textOf(
    "export const markup = '<p>a &middot; b</p>';",
  ),
  'apps/web/src/lib/tools/format.test.ts': textOf("expect(text).toBe('a \\u00B7 b');"),
  'apps/web/src/lib/components/chart.tsx': textOf(
    "export const label = 'a · b';",
    '<div>{/* · */}</div>',
  ),
  'apps/web/src/lib/tools/legacy.jsx': textOf("export const label = 'a \\u00B7 b';"),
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
    ...[11, 12, 13, 14, 15, 16].map((line) =>
      violationAt('apps/web/src/routes/work/+page.svelte', line),
    ),
    violationAt('apps/web/src/lib/components/badge.svelte', 5),
    violationAt('apps/web/src/lib/components/badge.svelte', 6),
    violationAt('apps/web/src/lib/components/badge.svelte', 8),
    violationAt('apps/web/src/lib/components/list.svelte', 2),
    violationAt('apps/web/src/lib/tools/format.ts', 2),
    violationAt('apps/web/src/lib/tools/format.ts', 4),
    violationAt('apps/web/src/lib/tools/format.ts', 6),
    violationAt('apps/web/src/lib/tools/format.ts', 7),
    violationAt('apps/web/src/lib/tools/format.ts', 8),
    ...[16, 17, 18, 19, 24, 26].map((line) =>
      violationAt('apps/web/src/lib/tools/format.ts', line),
    ),
    violationAt('apps/web/src/lib/tools/locales/en.json', 2),
    violationAt('apps/web/src/lib/tools/locales/en.json', 3),
    ...[3, 4, 5].map((line) => violationAt('apps/web/locales/ru.json', line)),
    violationAt('apps/web/src/app.html', 4),
    violationAt('apps/web/src/app.css', 3),
    violationAt('apps/web/src/app.css', 6),
    violationAt('apps/web/src/app.css', 7),
    violationAt('apps/web/src/app.css', 8),
    violationAt('apps/web/src/app.css', 9),
    violationAt('apps/web/src/app.css', 12),
    violationAt('apps/web/src/lib/test/format.test.ts', 1),
    violationAt('apps/web/src/lib/tools/load.mts', 1),
    violationAt('apps/web/src/lib/components/mark.svg', 2),
    violationAt('apps/web/src/lib/test/setup.ts', 2),
    violationAt('apps/web/src/lib/tools/format.test.ts', 1),
    violationAt('apps/web/src/lib/components/chart.tsx', 1),
    violationAt('apps/web/src/lib/tools/legacy.jsx', 1),
  ]);
});
