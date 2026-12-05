import { expect, test } from 'vitest';
import { checkPageImports } from '../../src/checks/page-imports.ts';
import { repositoryOf } from '../repository-of.ts';

const MESSAGE =
  "A page does not import another page's files: what two pages need lives in src/lib.";

function scriptOf(...imports: string[]): string {
  return ['<script lang="ts">', ...imports.map((line) => `  ${line}`), '</script>', ''].join('\n');
}

const FILES = {
  'apps/web/src/routes/work/+page.svelte': scriptOf(
    "import JobList from './components/job-list.svelte';",
    "import Form from '../settings/components/form.svelte';",
    "import Button from '$lib/components/button.svelte';",
    "import Row from './details/components/row.svelte';",
  ),
  'apps/web/src/routes/work/+page.ts': [
    "export { load } from './details/tools/load.ts';",
    "const parts = import.meta.glob('../settings/components/*.svelte');",
    `const view = import(\`../settings/\${name}.svelte\`);`,
    "import { x } from '$lib/../routes/settings/tools/x.ts';",
    "import { y } from '/src/routes/settings/tools/y.ts';",
    // A recursive glob takes in the child pages, or every page.
    "const below = import.meta.glob('./**/*.svelte');",
    "const all = import.meta.glob('../**/*.svelte');",
    "const own = import.meta.glob('./components/*.svelte');",
    "import raw from './tools/x.ts?raw';",
    "import { api } from '$lib/tools/api.ts';",
    "import { client } from '/src/lib/tools/api.ts';",
    "import { page } from '$app/state';",
    "import logo from '/static/x.png';",
    "import.meta.glob(['../[id]/components/*.svelte']);",
    'import.meta.glob([ // see [docs]',
    "  '../settings/tools/*.ts']);",
    "import.meta.glob(['./tools/[ab].ts', '../settings/x.ts']);",
    '/// <reference path="details/types/x.d.ts" />',
    "new URL('details/tools/worker.ts', import.meta.url);",
    "import.meta.glob('./{components,tools}/*.ts');",
    "import.meta.glob('./{components,details}/*.ts');",
    '',
  ].join('\n'),
  'apps/web/src/routes/work/details/+page.svelte': scriptOf(
    "import JobList from '../components/job-list.svelte';",
    "import Row from './components/row.svelte';",
  ),
  'apps/web/src/routes/work/tools/counters.svelte.ts':
    "import { count } from '../types/count.ts';\nimport { client } from '../../../lib/tools/api.ts';\n",
  'apps/web/src/routes/+layout.svelte': scriptOf(
    "import FilteredList from './components/filtered-list.svelte';",
  ),
  'apps/web/src/routes/settings/components/form.svelte': '',
  'apps/web/src/routes/work/tools/load.mts': "import { x } from '../../settings/tools/x.ts';\n",
};

test('a page is reported, with the line, for each import from the folder of another page', () => {
  const violations = checkPageImports(repositoryOf(FILES));
  expect(violations).toEqual([
    { path: 'apps/web/src/routes/work/+page.svelte', line: 3, message: MESSAGE },
    { path: 'apps/web/src/routes/work/+page.svelte', line: 5, message: MESSAGE },
    ...[1, 2, 3, 4, 5, 6, 7, 14, 16, 17, 18, 19, 21].map((line) => ({
      path: 'apps/web/src/routes/work/+page.ts',
      line,
      message: MESSAGE,
    })),
    { path: 'apps/web/src/routes/work/details/+page.svelte', line: 2, message: MESSAGE },
    { path: 'apps/web/src/routes/work/tools/load.mts', line: 1, message: MESSAGE },
  ]);
});
