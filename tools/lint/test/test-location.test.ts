import { beforeAll, expect, test } from 'vitest';
import { lintTree } from './lint-tree.ts';

const CAUGHT = [
  'packages/data/src/queue/claim.test.ts',
  'packages/data/src/queue/tools/test/claim.test.ts',
  'packages/data/test/claim.test.ts',
  'packages/machine/src/spawn.test.ts',
  'packages/shared/src/schema.test.ts',
  'apps/backend/src/test/start.test.ts',
  'apps/web/src/lib/tools/api.test.ts',
  'apps/web/src/routes/work/counters.spec.ts',
  'apps/web/src/routes/work/tools/test/counters.test.ts',
  'apps/web/test/page.test.ts',
  'tools/lint/src/walk.test.ts',
  'apps/backend/src/tools/start/test/start.test.ts',
  'packages/shared/src/tools/x/test/a.test.ts',
  'apps/backend/src/packages/x/test/b.test.ts',
  'tools/lint/src/apps/x/test/c.test.ts',
  'packages/shared/src/view.test.tsx',
  'loose.test.ts',
];

const PASSES = [
  'packages/data/src/queue/test/claim.test.ts',
  'packages/data/src/queue/test/lease/renew.test.ts',
  'packages/machine/src/spawn/test/kill.test.ts',
  'packages/shared/test/schema.test.ts',
  'apps/backend/test/start.test.ts',
  'apps/web/src/lib/test/api.test.ts',
  'apps/web/src/routes/test/home.test.ts',
  'apps/web/src/routes/work/test/counters.svelte.test.ts',
  'apps/web/src/routes/work/details/test/row.test.ts',
  'tools/lint/test/checks/layout.test.ts',
  'packages/data/src/queue/tools/claim.ts',
  'apps/backend/test/tools/start/test/deep.test.ts',
  'packages/shared/test/view.test.tsx',
];

let reportedPaths: string[] = [];

beforeAll(() => {
  const files = Object.fromEntries([...CAUGHT, ...PASSES].map((path) => [path, 'export {};\n']));
  reportedPaths = lintTree(files)
    .map((diagnostic) => diagnostic.path)
    .sort();
});

// An exact comparison proves both halves: every misplaced test is reported, and no file that
// lies where the layout puts it is.
test('the plugin reports exactly the test files that lie outside a test folder of the layout', () => {
  expect(reportedPaths).toEqual([...CAUGHT].sort());
});
