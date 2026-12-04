import { expect, test } from 'vitest';
import { isInInterfaceTestFolder } from '../../src/tools/layout.ts';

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
