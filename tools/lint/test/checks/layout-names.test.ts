import { expect, test } from 'vitest';
import { checkLayoutNames } from '../../src/checks/layout-names.ts';
import type { Violation } from '../../src/types/repository.ts';
import { repositoryOf } from '../repository-of.ts';

const PART_MESSAGE =
  "A part's folder holds only index.ts, routes.ts, store/, system/, clients/, tools/, types/ and test/.";
const SHARED_MESSAGE = 'src/lib holds only components/, tools/, types/ and test/.';
const PAGE_FILE_MESSAGE =
  "A page's folder holds only +page, +layout and +error files, components/, tools/, types/, test/ and child pages.";
const CHILD_PAGE_MESSAGE =
  'A folder inside a page is components/, tools/, types/, test/ or a child page with a +page, +layout or +error file.';
const ROUTE_FILE_PLACE_MESSAGE =
  'A route file does not lie inside components/, tools/, types/ or test/: SvelteKit would serve that folder as a page.';
const BACKEND_TOP_MESSAGE =
  'apps/backend/src holds at its top only folders and main.ts, app.ts: any other file goes into a folder named after its role.';
const LINT_TOP_MESSAGE =
  'tools/lint/src holds at its top only folders and repository.ts: any other file goes into a folder named after its role.';
const INSTALLER_TOP_MESSAGE =
  'tools/installer/src holds at its top only folders and build.ts: any other file goes into a folder named after its role.';
const IMPORT_TOP_MESSAGE =
  'tools/project-import/src holds at its top only folders and run.ts: any other file goes into a folder named after its role.';
const SHELL_TOP_MESSAGE =
  'apps/shell/src holds at its top only folders and main.rs, lib.rs: any other file goes into a folder named after its role.';
const SHARED_TOP_MESSAGE =
  'packages/shared/src holds at its top only folders: any other file goes into a folder named after its role.';
const DATA_TOP_MESSAGE =
  'packages/data/src holds at its top only folders: any other file goes into a folder named after its role.';
const MACHINE_TOP_MESSAGE =
  'packages/machine/src holds at its top only folders: any other file goes into a folder named after its role.';
const SYSTEM_TOP_MESSAGE =
  'packages/system/src holds at its top only folders: any other file goes into a folder named after its role.';

const CAUGHT: Violation[] = [
  { path: 'apps/backend/src/journal.ts', message: BACKEND_TOP_MESSAGE },
  { path: 'apps/backend/src/.gitkeep', message: BACKEND_TOP_MESSAGE },
  { path: 'packages/shared/src/app.ts', message: SHARED_TOP_MESSAGE },
  { path: 'tools/lint/src/main.ts', message: LINT_TOP_MESSAGE },
  { path: 'tools/installer/src/stray.ts', message: INSTALLER_TOP_MESSAGE },
  { path: 'tools/project-import/src/main.ts', message: IMPORT_TOP_MESSAGE },
  { path: 'apps/shell/src/job.rs', message: SHELL_TOP_MESSAGE },
  { path: 'packages/system/src/start.ts', message: SYSTEM_TOP_MESSAGE },
  { path: 'packages/data/src/index.ts', message: DATA_TOP_MESSAGE },
  { path: 'packages/machine/src/start.ts', message: MACHINE_TOP_MESSAGE },
  { path: 'packages/data/src/queue/helpers.ts', message: PART_MESSAGE },
  { path: 'packages/machine/src/spawn/lib', message: PART_MESSAGE },
  { path: 'packages/system/src/processes/helpers.ts', message: PART_MESSAGE },
  { path: 'packages/data/src/queue/client', message: PART_MESSAGE },
  { path: 'apps/web/src/lib/index.ts', message: SHARED_MESSAGE },
  { path: 'apps/web/src/lib/assets', message: SHARED_MESSAGE },
  { path: 'apps/web/src/routes/work/helpers.ts', message: PAGE_FILE_MESSAGE },
  { path: 'apps/web/src/routes/work/+server.ts', message: PAGE_FILE_MESSAGE },
  { path: 'apps/web/src/routes/work/parts', message: CHILD_PAGE_MESSAGE },
  { path: 'apps/web/src/routes/drafts', message: CHILD_PAGE_MESSAGE },
  {
    path: 'apps/web/src/routes/drafts/components/+page.svelte',
    message: ROUTE_FILE_PLACE_MESSAGE,
  },
  { path: 'apps/web/src/routes/work/components/+page.svelte', message: ROUTE_FILE_PLACE_MESSAGE },
  { path: 'apps/web/src/routes/work/test/+page.svelte', message: ROUTE_FILE_PLACE_MESSAGE },
  { path: 'apps/web/src/routes/tools/+page.svelte', message: ROUTE_FILE_PLACE_MESSAGE },
  { path: 'apps/web/src/routes/work/tools/api/+server.ts', message: ROUTE_FILE_PLACE_MESSAGE },
  { path: 'apps/web/src/routes/work/types/+props.d.ts', message: ROUTE_FILE_PLACE_MESSAGE },
  { path: 'apps/web/src/routes/only-test', message: CHILD_PAGE_MESSAGE },
  { path: 'apps/web/src/routes/only-declaration', message: CHILD_PAGE_MESSAGE },
  { path: 'apps/web/src/routes/work/+page.test.ts', message: PAGE_FILE_MESSAGE },
  { path: 'apps/web/src/routes/work/+page.d.ts', message: PAGE_FILE_MESSAGE },
  { path: 'apps/web/src/routes/work/+page.stories.svelte', message: PAGE_FILE_MESSAGE },
  { path: 'apps/web/src/routes/work/+page.whatever.ts', message: PAGE_FILE_MESSAGE },
  { path: 'apps/web/src/routes/work/+error.ts', message: PAGE_FILE_MESSAGE },
  { path: 'apps/web/src/routes/work/+page@x.ts', message: PAGE_FILE_MESSAGE },
  { path: 'apps/web/src/routes/work/+layout@.server.ts', message: PAGE_FILE_MESSAGE },
  { path: 'apps/web/src/routes/work/+page@group.server.js', message: PAGE_FILE_MESSAGE },
  { path: 'apps/web/src/routes/only-named-module', message: CHILD_PAGE_MESSAGE },
];

// The files behind CAUGHT. A folder is reported once, whatever it holds, and is not descended;
// only a route file inside one of a page's own folders is reported on its own.
const BREAKING = [
  // A top of src/ holds only its package's top files: a name allowed at another top is not.
  'apps/backend/src/journal.ts',
  // A dot file counts as any other file.
  'apps/backend/src/.gitkeep',
  'packages/shared/src/app.ts',
  'tools/lint/src/main.ts',
  'tools/installer/src/stray.ts',
  'tools/project-import/src/main.ts',
  'apps/shell/src/job.rs',
  // A package of parts holds parts only, not even an index.ts.
  'packages/system/src/start.ts',
  'packages/data/src/index.ts',
  'packages/machine/src/start.ts',
  'apps/web/src/routes/work/components/+page.svelte',
  'apps/web/src/routes/work/test/+page.svelte',
  'apps/web/src/routes/tools/+page.svelte',
  'apps/web/src/routes/work/tools/api/+server.ts',
  // SvelteKit stops the build on a + file of a name it does not know, a declaration too.
  'apps/web/src/routes/work/types/+props.d.ts',
  'packages/data/src/queue/helpers.ts',
  'apps/web/src/lib/index.ts',
  'apps/web/src/routes/work/helpers.ts',
  'apps/web/src/routes/work/+server.ts',
  'packages/machine/src/spawn/lib/x.ts',
  'packages/machine/src/spawn/lib/y.ts',
  'packages/system/src/processes/helpers.ts',
  // Only the names of the shape pass, not a name close to one of them.
  'packages/data/src/queue/client/x.ts',
  'apps/web/src/lib/assets/x.svg',
  'apps/web/src/lib/assets/y.svg',
  'apps/web/src/routes/work/parts/x.ts',
  'apps/web/src/routes/work/parts/inner/helpers.ts',
  'apps/web/src/routes/drafts/components/+page.svelte',
  // A + file that SvelteKit does not serve as a page, a layout or an error page makes no page,
  // and has no place at a page's top.
  'apps/web/src/routes/only-test/+page.test.ts',
  'apps/web/src/routes/only-declaration/+layout.d.ts',
  'apps/web/src/routes/work/+page.test.ts',
  'apps/web/src/routes/work/+page.d.ts',
  'apps/web/src/routes/work/+page.stories.svelte',
  'apps/web/src/routes/work/+page.whatever.ts',
  'apps/web/src/routes/work/+error.ts',
  // Only a .svelte file may name a layout: SvelteKit stops the build on a module that does.
  'apps/web/src/routes/work/+page@x.ts',
  'apps/web/src/routes/work/+layout@.server.ts',
  'apps/web/src/routes/work/+page@group.server.js',
  'apps/web/src/routes/only-named-module/+page@x.ts',
];

const PASSES = [
  'apps/backend/src/main.ts',
  'apps/backend/src/app.ts',
  // The folders at a top are not judged, nor a file outside src/.
  'apps/backend/src/system/listen.ts',
  'apps/backend/src/tools/main.ts',
  'apps/backend/test/start-entry.ts',
  'tools/lint/src/repository.ts',
  'tools/installer/src/build.ts',
  'tools/project-import/src/run.ts',
  'tools/installer/src/system/x.ts',
  'apps/shell/src/lib.rs',
  'apps/shell/src/system/mod.rs',
  'apps/shell/build.rs',
  'packages/shared/src/tools/x.ts',
  // The interface has no top of its own to check.
  'apps/web/src/app.html',
  'packages/data/src/queue/index.ts',
  'packages/data/src/queue/routes.ts',
  'packages/data/src/queue/store/claim.ts',
  'packages/data/src/queue/tools/dispatcher/run.ts',
  'packages/data/src/queue/types/queue.ts',
  'packages/data/src/queue/test/claim.test.ts',
  'packages/data/src/database/system/server.ts',
  'packages/data/src/model-layer/clients/model-list.ts',
  'packages/machine/src/spawn/index.ts',
  'packages/system/src/processes/system/x.ts',
  'packages/system/src/processes/clients/x.ts',
  'apps/web/src/lib/components/button.svelte',
  'apps/web/src/lib/tools/api/client.ts',
  'apps/web/src/lib/types/api.ts',
  'apps/web/src/lib/test/api.test.ts',
  'apps/web/src/routes/+layout.svelte',
  'apps/web/src/routes/+layout.ts',
  'apps/web/src/routes/+page.svelte',
  'apps/web/src/routes/+error.svelte',
  'apps/web/src/routes/components/filtered-list.svelte',
  'apps/web/src/routes/tools/helpers.ts',
  // + files that SvelteKit skips: tests, stories, a route's declarations, other extensions.
  'apps/web/src/routes/work/test/+page.test.ts',
  'apps/web/src/routes/test/+layout.test.ts',
  'apps/web/src/routes/work/test/+server.spec.ts',
  'apps/web/src/routes/work/components/+page.stories.svelte',
  'apps/web/src/routes/work/types/+page.d.ts',
  'apps/web/src/routes/work/types/+page.svelte.d.ts',
  'apps/web/src/routes/work/components/+notes.md',
  'apps/web/src/routes/work/+page.svelte',
  'apps/web/src/routes/work/+page.server.ts',
  'apps/web/src/routes/work/+page@(group).svelte',
  'apps/web/src/routes/work/+layout.server.ts',
  'apps/web/src/routes/work/+layout@.svelte',
  'apps/web/src/routes/work/+page.js',
  'apps/web/src/routes/work/components/inner/row.svelte',
  'apps/web/src/routes/work/tools/counters.svelte.ts',
  'apps/web/src/routes/work/types/job.ts',
  'apps/web/src/routes/work/test/counters.test.ts',
  'apps/web/src/routes/work/details/+page.svelte',
  'apps/web/src/routes/work/[id]/+page.svelte',
  'apps/web/src/routes/(group)/work/+page.svelte',
  'apps/web/src/routes/settings/profile/+page.svelte',
  'apps/web/src/routes/settings/profile/components/form.svelte',
];

function byPath(left: Violation, right: Violation): number {
  return left.path.localeCompare(right.path);
}

// An exact comparison proves both halves: every entry outside the shape is reported once, and
// no entry the layout allows is.
test('the check reports exactly the entries outside a top of src/ or the shape of a part, a page or src/lib', () => {
  const files = Object.fromEntries([...BREAKING, ...PASSES].map((path) => [path, '']));
  const violations = checkLayoutNames(repositoryOf(files));
  expect(violations.sort(byPath)).toEqual([...CAUGHT].sort(byPath));
});
