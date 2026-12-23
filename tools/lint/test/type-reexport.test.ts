import { beforeAll, expect, test } from 'vitest';
import { LINT_TREE_TIMEOUT_MS, lintTree } from './lint-tree.ts';

const DECLARED_MESSAGE =
  'An exported type is declared in a types/ folder: of its part, page, src/lib or package.';
const REEXPORTED_MESSAGE =
  'A type is re-exported only in index.ts: other files import it from types/.';
const STAR_MESSAGE = 'An export * is written only in index.ts, whatever it passes on.';

type Places = { declared: string[]; reexported: string[]; star: string[] };

function lines(...rows: string[]): string {
  return `${rows.join('\n')}\n`;
}

const REEXPORT = "export type { Row } from './queue.ts';";

const NESTED_GLOBAL = lines(
  "import * as shared from './types/queue.ts';",
  'type Row = { id: number };',
  'declare global {',
  '  import Row = shared.Row;',
  '}',
  'export type { Row };',
);
const NESTED_NAMESPACE = lines(
  "import * as shared from './types/queue.ts';",
  'type Row = { id: number };',
  'declare namespace Legacy {',
  '  import Row = shared.Row;',
  '}',
  'export type { Row };',
);
const AMBIENT_MODULE = lines(
  "declare module '@mythori/elsewhere' {",
  "  import type { Row } from '@mythori/shared';",
  '  export type { Row };',
  '}',
);
const AMBIENT_MODULE_SPECIFIER = lines(
  "declare module '@mythori/elsewhere' {",
  "  import type { Row } from '@mythori/shared';",
  '  export { type Row };',
  '}',
);
const SEPARATE_MODULES = lines(
  "declare module 'one' {",
  "  import type { Row } from '@mythori/shared';",
  '}',
  "declare module 'two' {",
  '  type Row = string;',
  '  export type { Row };',
  '}',
);

const FILES: Record<string, string> = {
  'packages/data/src/queue/tools/forward.ts': lines(
    "export type { Row } from '../types/queue.ts';",
    "export { type Row as QueueRow } from '../types/queue.ts';",
    "export { value, type Row as Mixed } from './both.ts';",
    "export type * from '../types/queue.ts';",
  ),
  'packages/data/src/queue/types/again.ts': lines(REEXPORT),
  'packages/data/src/queue/tools/reindex.ts': lines(REEXPORT),
  'packages/shared/src/schemas/settings.ts': lines('export type Row = { id: string };', REEXPORT),
  'apps/backend/src/routes.ts': lines(REEXPORT),
  'apps/web/src/lib/tools/events.ts': lines(REEXPORT),
  'apps/web/src/lib/components/card.svelte': lines(
    '<script lang="ts" module>',
    `  ${REEXPORT}`,
    '</script>',
  ),
  'packages/data/src/queue/tools/star.ts': lines(
    "export * from '../types/queue.ts';",
    "export * as queue from '../types/queue.ts';",
  ),
  'packages/data/src/queue/types/relay.ts': lines(
    "import type { Row } from './queue.ts';",
    'export type { Row };',
  ),
  'packages/data/src/queue/tools/relay.ts': lines(
    "import { type Row as Held, value } from '../types/queue.ts';",
    'export { type Held, value };',
  ),
  'packages/machine/src/spawn/tools/forward.ts': lines(REEXPORT),
  'tools/lint/src/forward.ts': lines(REEXPORT),
  'apps/web/src/lib/components/relay.svelte': lines(
    '<script lang="ts" module>',
    "  import type { Row } from '../types/api.ts';",
    '  export type { Row };',
    '</script>',
  ),
  'packages/data/src/queue/tools/noted.ts': lines(
    "import type { Row } from '../types/queue.ts';",
    'export { type /* public */ Row };',
    "export { type /* public */ Other } from '../types/queue.ts';",
    "export { type /* c */ as kind } from './both.ts';",
    "export { type /* a */ Third as /* b */ Fourth } from '../types/queue.ts';",
  ),
  'packages/data/src/queue/tools/commented.ts': lines(
    "import { type } from './both.ts';",
    "import type { Row } from '../types/queue.ts';",
    'export { type /* c */ as /* d */ kind };',
    "export { type /* c */ as /* d */ kind2 } from './both.ts';",
    'export {',
    '  type // a /*',
    '  as /* b */ other,',
    '};',
    'export { type /* c */ Row as /* d */ Two };',
    "export { type /* c */ Row as /* d */ Three } from '../types/queue.ts';",
  ),
  'packages/data/src/queue/tools/line-commented.ts': lines(
    "import type { Row } from '../types/queue.ts';",
    'export {',
    '  type // why',
    '  Row,',
    '};',
    'export {',
    '  type // why',
    '  Row as Renamed,',
    '};',
    'export {',
    '  type // why',
    '  Other,',
    "} from '../types/queue.ts';",
    'export {',
    '  type // why',
    '  Third as Fourth,',
    "} from '../types/queue.ts';",
  ),
  'packages/data/src/queue/tools/equals-type.ts': lines(
    "import Row = require('../types/queue.ts');",
    'export { type Row };',
  ),
  'packages/data/src/queue/tools/equals-type-clause.ts': lines(
    "import Row = require('../types/queue.ts');",
    'export type { Row };',
  ),
  'packages/data/src/queue/tools/type-equals.ts': lines(
    "import type Row = require('../types/queue.ts');",
    'export { type Row as Renamed };',
    'export type { Row };',
  ),
  'packages/data/src/queue/tools/equals-qualified.ts': lines(
    "import * as queue from '../types/queue.ts';",
    'import Row = queue.Row;',
    'export { type Row };',
    'export type { Row as Again };',
  ),
  'packages/data/src/queue/types/again-equals.ts': lines(
    "import Row = require('./queue.ts');",
    'export { type Row };',
  ),
  'packages/data/src/queue/types/again-type-equals.ts': lines(
    "import type Row = require('./queue.ts');",
    'export { type Row };',
    'export type { Row as Again };',
  ),
  'packages/data/src/queue/types/again-qualified.ts': lines(
    "import * as queue from './queue.ts';",
    'import Row = queue.Row;',
    'export type { Row };',
  ),
  'packages/data/src/queue/tools/ambient.d.ts': lines(
    "import Row = require('../types/queue.ts');",
    'export { type Row };',
  ),
  'packages/data/src/queue/tools/member-name.ts': lines(
    "import * as queue from '../types/queue.ts';",
    'import Other = queue.Row;',
    'type Row = string;',
    'export { type Row };',
    'export const other: Other | Row = 1;',
  ),
  'packages/data/src/nested-global/index.ts': NESTED_GLOBAL,
  'packages/data/src/nested-namespace/index.ts': NESTED_NAMESPACE,
  'packages/data/src/queue/tools/nested-global.ts': NESTED_GLOBAL,
  'packages/data/src/queue/tools/nested-namespace.ts': NESTED_NAMESPACE,
  'packages/data/src/queue/tools/nested-module.ts': lines(
    'type Row = { id: number };',
    "declare module 'elsewhere' {",
    "  import type { Row } from '../types/queue.ts';",
    '}',
    'export type { Row };',
  ),
  'packages/data/src/queue/types/ambient-module.d.ts': AMBIENT_MODULE,
  'packages/data/src/queue/tools/ambient-module.d.ts': AMBIENT_MODULE,
  'packages/data/src/queue/types/ambient-module-specifier.d.ts': AMBIENT_MODULE_SPECIFIER,
  'packages/data/src/queue/tools/ambient-module-specifier.d.ts': AMBIENT_MODULE_SPECIFIER,
  'packages/data/src/queue/tools/separate-modules.d.ts': SEPARATE_MODULES,
  'packages/data/src/model/tools/via-index.ts': lines(
    "export * from '../../queue/index.ts';",
    "export * as queue from '../../queue/index.ts';",
    "export * from '@mythori/shared';",
    "export * from 'zod';",
    "export * from './both.ts';",
    "export * as both from '../reindex.ts';",
    "export * from '$lib/tools/api/client.ts';",
    "export * from '$lib/types/api.ts';",
    "export * from './index.ts';",
  ),
  'apps/web/src/lib/tools/events/stream.ts': lines(
    "export * from '$lib/tools/api';",
    "export * from '../api';",
    "export * as api from '$lib/tools/api/index.ts';",
    "export * from './parse.ts';",
    "export * from '../api/client.ts';",
    "export * from './row.svelte';",
    "export * from '$lib/tools/api/client.ts';",
    "export * from '~/tools/x.ts';",
    "export * from '#internal/x.ts';",
    "export * from '..';",
    "export * from './index.js';",
    "export * from './types.ts';",
    'export * from "../api/client.ts";',
    "export * from './state.svelte.ts';",
    "export * from './index.svelte.ts';",
  ),
  'packages/data/src/queue/tools/values.ts': lines(
    "export { value } from './both.ts';",
    "export * from './both.ts';",
    "export * as both from './both.ts';",
    "export /* c */ * from './both.ts';",
  ),
  'packages/data/src/queue/types/all.ts': lines("export * from './queue.ts';"),
  'packages/data/src/queue/types/sub/deep.ts': lines("export * from './other.ts';"),
  'packages/data/src/queue/types/sub/up.ts': lines("export * as all from '../queue.ts';"),
  'packages/shared/src/schemas/types/nested/barrel.ts': lines("export * from './settings.ts';"),
  'packages/machine/src/spawn/tools/barrel.ts': lines("export * from './kill.ts';"),
  'apps/backend/src/barrel.ts': lines("export * from './start.ts';"),
  'tools/lint/src/barrel.ts': lines("export * from './walk.ts';"),
  'apps/web/src/lib/components/barrel.svelte': lines(
    '<script lang="ts" module>',
    "  export * from '../tools/api.ts';",
    '</script>',
  ),

  'packages/data/src/queue/index.ts': lines(
    "export type { Row } from './types/queue.ts';",
    "export { type Row as QueueRow } from './types/queue.ts';",
    "export * from './types/queue.ts';",
    "import type { Row as Imported } from './types/queue.ts';",
    'export type { Imported };',
    "import Row = require('./types/queue.ts');",
    'export { type Row };',
    'export type { Row as Again };',
  ),
  'packages/data/src/queue/types/index.ts': lines(REEXPORT),
  'packages/shared/src/index.ts': lines(
    "export type { Settings } from './schemas/types/settings.ts';",
  ),
  'packages/data/src/model/index.ts': lines(
    "export * from '../queue/index.ts';",
    "export * from '@mythori/shared';",
  ),
  'packages/data/src/queue/types/sub/index.ts': lines("export * from './other.ts';"),
  'packages/data/src/queue/tools/es-value.ts': lines(
    "import { EventEmitter } from 'node:events';",
    'export { EventEmitter };',
  ),
  'packages/data/src/queue/tools/equals-require.ts': lines(
    "import EventEmitter = require('node:events');",
    'export { EventEmitter };',
  ),
  'packages/data/src/queue/types/member-name.ts': lines(
    "import * as queue from './queue.ts';",
    'import Other = queue.Row;',
    'type Row = string;',
    'export { type Row };',
    'export const other: Other | Row = 1;',
  ),
  'packages/data/src/queue/types/local.ts': NESTED_GLOBAL,
  'packages/data/src/queue/types/local-namespace.ts': NESTED_NAMESPACE,
  'packages/data/src/queue/types/separate-modules.d.ts': SEPARATE_MODULES,
};

const REEXPORTED_CAUGHT = [
  'packages/data/src/queue/tools/forward.ts:1',
  'packages/data/src/queue/tools/forward.ts:2',
  'packages/data/src/queue/tools/forward.ts:3',
  'packages/data/src/queue/types/again.ts:1',
  'packages/data/src/queue/tools/reindex.ts:1',
  'packages/shared/src/schemas/settings.ts:2',
  'apps/backend/src/routes.ts:1',
  'apps/web/src/lib/tools/events.ts:1',
  'apps/web/src/lib/components/card.svelte:2',
  'packages/data/src/queue/types/relay.ts:2',
  'packages/data/src/queue/tools/relay.ts:2',
  'packages/machine/src/spawn/tools/forward.ts:1',
  'tools/lint/src/forward.ts:1',
  'apps/web/src/lib/components/relay.svelte:3',
  'packages/data/src/queue/tools/noted.ts:2',
  'packages/data/src/queue/tools/noted.ts:3',
  'packages/data/src/queue/tools/noted.ts:5',
  'packages/data/src/queue/tools/commented.ts:9',
  'packages/data/src/queue/tools/commented.ts:10',
  'packages/data/src/queue/tools/line-commented.ts:3',
  'packages/data/src/queue/tools/line-commented.ts:7',
  'packages/data/src/queue/tools/line-commented.ts:11',
  'packages/data/src/queue/tools/line-commented.ts:15',
  'packages/data/src/queue/tools/equals-type.ts:2',
  'packages/data/src/queue/tools/equals-type-clause.ts:2',
  'packages/data/src/queue/tools/type-equals.ts:2',
  'packages/data/src/queue/tools/type-equals.ts:3',
  'packages/data/src/queue/tools/equals-qualified.ts:3',
  'packages/data/src/queue/tools/equals-qualified.ts:4',
  'packages/data/src/queue/types/again-equals.ts:2',
  'packages/data/src/queue/types/again-type-equals.ts:2',
  'packages/data/src/queue/types/again-type-equals.ts:3',
  'packages/data/src/queue/types/again-qualified.ts:3',
  'packages/data/src/queue/tools/ambient.d.ts:2',
  'packages/data/src/queue/types/ambient-module.d.ts:3',
  'packages/data/src/queue/tools/ambient-module.d.ts:3',
  'packages/data/src/queue/types/ambient-module-specifier.d.ts:3',
  'packages/data/src/queue/tools/ambient-module-specifier.d.ts:3',
];

const STAR_CAUGHT = [
  'packages/data/src/queue/tools/forward.ts:4',
  'packages/data/src/queue/tools/star.ts:1',
  'packages/data/src/queue/tools/star.ts:2',
  'packages/data/src/model/tools/via-index.ts:1',
  'packages/data/src/model/tools/via-index.ts:2',
  'packages/data/src/model/tools/via-index.ts:3',
  'packages/data/src/model/tools/via-index.ts:4',
  'packages/data/src/model/tools/via-index.ts:5',
  'packages/data/src/model/tools/via-index.ts:6',
  'packages/data/src/model/tools/via-index.ts:7',
  'packages/data/src/model/tools/via-index.ts:8',
  'packages/data/src/model/tools/via-index.ts:9',
  'apps/web/src/lib/tools/events/stream.ts:1',
  'apps/web/src/lib/tools/events/stream.ts:2',
  'apps/web/src/lib/tools/events/stream.ts:3',
  'apps/web/src/lib/tools/events/stream.ts:4',
  'apps/web/src/lib/tools/events/stream.ts:5',
  'apps/web/src/lib/tools/events/stream.ts:6',
  'apps/web/src/lib/tools/events/stream.ts:7',
  'apps/web/src/lib/tools/events/stream.ts:8',
  'apps/web/src/lib/tools/events/stream.ts:9',
  'apps/web/src/lib/tools/events/stream.ts:10',
  'apps/web/src/lib/tools/events/stream.ts:11',
  'apps/web/src/lib/tools/events/stream.ts:12',
  'apps/web/src/lib/tools/events/stream.ts:13',
  'apps/web/src/lib/tools/events/stream.ts:14',
  'apps/web/src/lib/tools/events/stream.ts:15',
  'packages/data/src/queue/tools/values.ts:2',
  'packages/data/src/queue/tools/values.ts:3',
  'packages/data/src/queue/tools/values.ts:4',
  'packages/data/src/queue/types/all.ts:1',
  'packages/data/src/queue/types/sub/deep.ts:1',
  'packages/data/src/queue/types/sub/up.ts:1',
  'packages/shared/src/schemas/types/nested/barrel.ts:1',
  'packages/machine/src/spawn/tools/barrel.ts:1',
  'apps/backend/src/barrel.ts:1',
  'tools/lint/src/barrel.ts:1',
  'apps/web/src/lib/components/barrel.svelte:2',
];

// Each declaration of this tree stands beside a re-export, or an import that does not bind its
// name in the export's own scope; any other declaration message here is a re-export misread.
const DECLARED_CAUGHT = [
  'packages/shared/src/schemas/settings.ts:1',
  'packages/data/src/queue/tools/member-name.ts:4',
  'packages/data/src/nested-global/index.ts:6',
  'packages/data/src/nested-namespace/index.ts:6',
  'packages/data/src/queue/tools/nested-global.ts:6',
  'packages/data/src/queue/tools/nested-namespace.ts:6',
  'packages/data/src/queue/tools/nested-module.ts:5',
  'packages/data/src/queue/tools/separate-modules.d.ts:6',
];

const EXPECTED: Places = {
  declared: [...DECLARED_CAUGHT].sort(),
  reexported: [...REEXPORTED_CAUGHT].sort(),
  star: [...STAR_CAUGHT].sort(),
};

function placesOf(parent?: string): Places {
  const places: Places = { declared: [], reexported: [], star: [] };
  for (const diagnostic of lintTree(FILES, parent)) {
    const place = `${diagnostic.path}:${diagnostic.line}`;
    if (diagnostic.message === DECLARED_MESSAGE) {
      places.declared.push(place);
    }
    if (diagnostic.message === REEXPORTED_MESSAGE) {
      places.reexported.push(place);
    }
    if (diagnostic.message === STAR_MESSAGE) {
      places.star.push(place);
    }
  }
  places.declared.sort();
  places.reexported.sort();
  places.star.sort();
  return places;
}

let places: Places = { declared: [], reexported: [], star: [] };

beforeAll(() => {
  places = placesOf();
}, LINT_TREE_TIMEOUT_MS);

// Exact comparisons prove both halves: every caught line is reported with its message, and no
// line of a file that keeps the rule is.
test('the plugins report exactly the type re-exports and the export * outside an index.ts', () => {
  expect(places).toEqual(EXPECTED);
});

test('the plugins report the same re-exports when the repository lies below types/clone', {
  timeout: LINT_TREE_TIMEOUT_MS,
}, () => {
  expect(placesOf('types/clone')).toEqual(EXPECTED);
});
