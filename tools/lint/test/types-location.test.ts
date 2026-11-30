import { beforeAll, expect, test } from 'vitest';
import { lintTree } from './lint-tree.ts';

const DECLARED_MESSAGE =
  'An exported type is declared in a types/ folder: of its part, page, src/lib or package.';
const REEXPORTED_MESSAGE =
  'A type is re-exported only in index.ts: other files import it from types/.';

function lines(...rows: string[]): string {
  return `${rows.join('\n')}\n`;
}

const DECLARATION = 'export type Row = { id: string };';
const REEXPORT = "export type { Row } from './queue.ts';";

const FILES: Record<string, string> = {
  'packages/data/src/queue/tools/claim.ts': lines(
    'type Local = { id: string };',
    'export type Alias = { id: string };',
    'export type Generic<T> = { value: T };',
    'export interface Shape { id: string }',
    'export interface Wider extends Shape { name: string }',
    'export type { Local };',
    'export { type Local as Renamed };',
  ),
  'packages/data/src/queue/tools/lease.ts': lines('export default interface Lease { id: string }'),
  'packages/data/src/queue/tools/dispatcher/types/job.ts': lines(DECLARATION),
  'packages/data/src/queue/store/index.ts': lines(DECLARATION),
  'packages/machine/src/spawn.ts': lines(DECLARATION),
  'packages/machine/types/spawn.ts': lines(DECLARATION),
  'packages/shared/src/schemas/settings.ts': lines(DECLARATION, REEXPORT),
  'apps/backend/src/start.ts': lines(DECLARATION),
  'tools/lint/src/walk.ts': lines(DECLARATION),
  'apps/web/src/lib/tools/api.ts': lines(DECLARATION),
  'apps/web/src/routes/work/+page.ts': lines(DECLARATION),
  'apps/web/src/routes/work/tools/types/row.ts': lines(DECLARATION),
  'apps/web/src/routes/work/components/list.svelte': lines(
    '<script lang="ts" module>',
    `  ${DECLARATION}`,
    '</script>',
  ),

  'packages/data/src/queue/types/queue.ts': lines(DECLARATION),
  'packages/data/src/queue/tools/plan.ts': lines(
    'type Hidden = { id: string };',
    'const Row = 1;',
    'export { Row };',
    'export function plan(): Hidden {',
    '  type Row = { id: string };',
    "  const row: Row = { id: 'a' };",
    '  return row;',
    '}',
  ),
  'packages/machine/src/spawn/types/spawn.ts': lines(DECLARATION),
  'packages/shared/src/schemas/types/settings.ts': lines(DECLARATION),
  'apps/backend/src/types/start.ts': lines(DECLARATION),
  'tools/lint/src/types/repository.ts': lines(DECLARATION),
  'apps/web/src/lib/types/api.ts': lines(DECLARATION),
  'apps/web/src/routes/work/types/row.ts': lines(DECLARATION),
  'apps/web/src/routes/work/details/types/row.ts': lines(DECLARATION),
  'apps/web/src/routes/work/components/row.svelte': lines(
    '<script lang="ts">',
    '  interface Props { name: string }',
    '  let { name }: Props = $props();',
    '</script>',
    '',
    '<p>{name}</p>',
  ),

  'packages/data/src/queue/tools/forward.ts': lines(
    "export type { Row } from '../types/queue.ts';",
    "export { type Row as QueueRow } from '../types/queue.ts';",
    "export { value, type Row as Mixed } from './both.ts';",
    "export type * from '../types/queue.ts';",
  ),
  'packages/data/src/queue/types/again.ts': lines(REEXPORT),
  'packages/data/src/queue/tools/reindex.ts': lines(REEXPORT),
  'apps/backend/src/routes.ts': lines(REEXPORT),
  'apps/web/src/lib/tools/events.ts': lines(REEXPORT),
  'apps/web/src/lib/components/card.svelte': lines(
    '<script lang="ts" module>',
    `  ${REEXPORT}`,
    '</script>',
  ),

  'packages/data/src/queue/index.ts': lines(
    "export type { Row } from './types/queue.ts';",
    "export { type Row as QueueRow } from './types/queue.ts';",
  ),
  'packages/data/src/queue/types/index.ts': lines(REEXPORT),
  'packages/shared/src/index.ts': lines(
    "export type { Settings } from './schemas/types/settings.ts';",
  ),
  'packages/data/src/queue/tools/values.ts': lines(
    "export { value } from './both.ts';",
    "export * from './both.ts';",
  ),
};

const DECLARED_CAUGHT = [
  'packages/data/src/queue/tools/claim.ts:2',
  'packages/data/src/queue/tools/claim.ts:3',
  'packages/data/src/queue/tools/claim.ts:4',
  'packages/data/src/queue/tools/claim.ts:5',
  'packages/data/src/queue/tools/claim.ts:6',
  'packages/data/src/queue/tools/claim.ts:7',
  'packages/data/src/queue/tools/lease.ts:1',
  'packages/data/src/queue/tools/dispatcher/types/job.ts:1',
  'packages/data/src/queue/store/index.ts:1',
  'packages/machine/src/spawn.ts:1',
  'packages/machine/types/spawn.ts:1',
  'packages/shared/src/schemas/settings.ts:1',
  'apps/backend/src/start.ts:1',
  'tools/lint/src/walk.ts:1',
  'apps/web/src/lib/tools/api.ts:1',
  'apps/web/src/routes/work/+page.ts:1',
  'apps/web/src/routes/work/tools/types/row.ts:1',
  'apps/web/src/routes/work/components/list.svelte:2',
];

const REEXPORTED_CAUGHT = [
  'packages/data/src/queue/tools/forward.ts:1',
  'packages/data/src/queue/tools/forward.ts:2',
  'packages/data/src/queue/tools/forward.ts:3',
  'packages/data/src/queue/tools/forward.ts:4',
  'packages/data/src/queue/types/again.ts:1',
  'packages/data/src/queue/tools/reindex.ts:1',
  'packages/shared/src/schemas/settings.ts:2',
  'apps/backend/src/routes.ts:1',
  'apps/web/src/lib/tools/events.ts:1',
  'apps/web/src/lib/components/card.svelte:2',
];

const declared: string[] = [];
const reexported: string[] = [];

beforeAll(() => {
  const diagnostics = lintTree(FILES);
  for (const diagnostic of diagnostics) {
    const place = `${diagnostic.path}:${diagnostic.line}`;
    if (diagnostic.message === DECLARED_MESSAGE) {
      declared.push(place);
    }
    if (diagnostic.message === REEXPORTED_MESSAGE) {
      reexported.push(place);
    }
  }
  declared.sort();
  reexported.sort();
});

// Exact comparisons prove both halves: every caught line is reported, and no line of a file
// that keeps the rule is.
test('the plugin reports exactly the exported types declared outside a types folder', () => {
  expect(declared).toEqual([...DECLARED_CAUGHT].sort());
});

test('the plugin reports exactly the types re-exported outside an index.ts', () => {
  expect(reexported).toEqual([...REEXPORTED_CAUGHT].sort());
});
