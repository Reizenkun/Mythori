import { beforeAll, expect, test } from 'vitest';
import { lintTree } from './lint-tree.ts';

const REEXPORTED_MESSAGE =
  'A type is re-exported only in index.ts: other files import it from types/.';

const FILES: Record<string, string> = {
  'packages/data/src/queue/types/all.ts': "export * from './queue.ts';\n",
  'packages/data/src/queue/types/sub/deep.ts': "export * from './other.ts';\n",
  'packages/data/src/queue/types/sub/up.ts': "export * as all from '../queue.ts';\n",
  'packages/shared/src/schemas/types/nested/barrel.ts': "export * from './settings.ts';\n",

  'packages/data/src/queue/types/sub/index.ts': "export * from './other.ts';\n",
  'packages/data/src/queue/tools/values.ts': "export * from './both.ts';\n",
};

const CAUGHT = [
  'packages/data/src/queue/types/all.ts:1',
  'packages/data/src/queue/types/sub/deep.ts:1',
  'packages/data/src/queue/types/sub/up.ts:1',
  'packages/shared/src/schemas/types/nested/barrel.ts:1',
];

function reexportedPlaces(parent?: string): string[] {
  const places: string[] = [];
  for (const diagnostic of lintTree(FILES, parent)) {
    if (diagnostic.message === REEXPORTED_MESSAGE) {
      places.push(`${diagnostic.path}:${diagnostic.line}`);
    }
  }
  return places.sort();
}

let places: string[] = [];

beforeAll(() => {
  places = reexportedPlaces();
});

// An exact comparison proves both halves: every star re-export inside a types folder is
// reported, and neither one in an index.ts nor one outside a types folder is.
test('the plugins report exactly the star re-exports in a types folder outside an index.ts', () => {
  expect(places).toEqual([...CAUGHT].sort());
});

test('the plugins report the same star re-exports when the repository lies below types/clone', () => {
  expect(reexportedPlaces('types/clone')).toEqual([...CAUGHT].sort());
});
