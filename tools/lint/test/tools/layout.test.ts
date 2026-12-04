import { expect, test } from 'vitest';
import { isInInterfaceTestFolder, isInTestFolder, roleOf } from '../../src/tools/layout.ts';

test.each([
  'apps/web/src/lib/test/setup.ts',
  'apps/web/src/lib/test/helpers/render.ts',
  'apps/web/src/routes/test/home.test.ts',
  'apps/web/src/routes/work/test/counters.test.ts',
  'apps/web/src/routes/work/details/test/helpers/row.ts',
])('%s lies in a test folder of the interface', (path) => {
  expect(isInInterfaceTestFolder(path)).toBe(true);
});

// A test/ folder below a page's components/ or tools/, or outside src/lib/test and the pages,
// holds code that production may import; a file's name does not make it a test.
test.each([
  'apps/web/src/routes/work/tools/test/x.ts',
  'apps/web/src/routes/work/components/test/x.ts',
  'apps/web/src/lib/tools/test/x.ts',
  'apps/web/src/lib/tools/format.test.ts',
  'apps/web/test/x.ts',
  'packages/data/src/queue/test/claim.test.ts',
])('%s lies in no test folder of the interface', (path) => {
  expect(isInInterfaceTestFolder(path)).toBe(false);
});

// In a package of parts the folder right under the part is the role; elsewhere, the first folder
// below src/ named after a role. Without src/ as the third folder a file has no role.
test.each([
  ['packages/data/src/queue/tools/dispatcher/run.ts', 'tools'],
  ['packages/data/src/tools/system/run.ts', 'system'],
  ['packages/data/src/queue/index.ts', undefined],
  ['packages/data/src/queue/test/tools/x.test.ts', 'test'],
  ['apps/backend/src/tools/port-line.ts', 'tools'],
  ['apps/backend/test/tools/x.test.ts', undefined],
  ['tools/lint/src/repository.ts', undefined],
  ['tools/lint/src/checks/x.ts', undefined],
  ['tools/lint/src/tools/imports.ts', 'tools'],
  ['apps/web/src/lib/tools/api/client.ts', 'tools'],
  ['apps/web/src/routes/work/tools/x.ts', 'tools'],
])('the role of %s is %s', (path, role) => {
  expect(roleOf(path)).toBe(role);
});

test.each([
  ['packages/data/src/queue/test/store/claim.test.ts', true],
  ['packages/data/src/queue/test/queue-database.ts', true],
  ['apps/backend/test/app.test.ts', true],
  ['packages/data/src/test-service/system/service-stub.ts', false],
  ['packages/data/src/queue/store/claim.ts', false],
])('%s lies in a test folder: %s', (path, isTest) => {
  expect(isInTestFolder(path)).toBe(isTest);
});
