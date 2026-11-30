import { expect, test } from 'vitest';
import { checkPageImports } from '../../src/checks/page-imports.ts';
import { repositoryOf } from './repository-of.ts';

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
  'apps/web/src/routes/work/+page.ts': "export { load } from './details/tools/load.ts';\n",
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
    { path: 'apps/web/src/routes/work/+page.ts', line: 1, message: MESSAGE },
    { path: 'apps/web/src/routes/work/details/+page.svelte', line: 2, message: MESSAGE },
    { path: 'apps/web/src/routes/work/tools/load.mts', line: 1, message: MESSAGE },
  ]);
});
