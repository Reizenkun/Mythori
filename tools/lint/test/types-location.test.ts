import { beforeAll, expect, test } from 'vitest';
import { LINT_TREE_TIMEOUT_MS, lintTree } from './lint-tree.ts';

const DECLARED_MESSAGE =
  'An exported type is declared in a types/ folder: of its part, page, src/lib or package.';
const REEXPORTED_MESSAGE =
  'A type is re-exported only in index.ts: other files import it from types/.';

type Places = { declared: string[]; reexported: string[] };

function lines(...rows: string[]): string {
  return `${rows.join('\n')}\n`;
}

const DECLARATION = 'export type Row = { id: string };';
const IMPORT = "import type { Other } from '../types/other.ts';";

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
  'packages/system/types/kill.ts': lines(DECLARATION),
  'packages/shared/src/schemas/settings.ts': lines(DECLARATION),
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
  'packages/data/src/queue/tools/ambient.ts': lines(
    'export declare type Ambient = { id: string };',
    'export declare interface Shape { id: string }',
    'export declare namespace Group {',
    '  type Inner = 1;',
    '}',
    'export declare const value: number;',
    'export declare function run(): void;',
  ),
  'packages/shared/src/ambient.d.ts': lines('export declare type Ambient = { id: string };'),
  'packages/data/src/queue/tools/listed.ts': lines(
    'type Listed = { id: string };',
    'type Second = { id: string };',
    'export type { Listed, Second };',
  ),
  'apps/backend/src/packages/data/src/start.ts': lines(DECLARATION),
  'packages/data/src/queue/tools/lint/types/row.ts': lines(DECLARATION),
  'packages/data/src/model/tools/ambient.d.ts': lines(
    "import type { Other } from '../types/other.ts';",
    'interface Implicit { id: Other }',
    'type AlsoImplicit = 1;',
    'declare namespace Group {',
    '  type Inner = 2;',
    '}',
    'declare global {',
    '  interface Window { x: 1 }',
    '}',
    'declare const value: number;',
  ),
  'packages/data/src/model/tools/made.d.ts': lines(
    IMPORT,
    'interface Hidden { id: Other }',
    'export declare function make(): Hidden;',
  ),
  'packages/data/src/model/tools/global-name.d.ts': lines(
    IMPORT,
    'interface Shape { id: Other }',
    'export as namespace Lib;',
  ),
  'packages/data/src/model/tools/beside.d.ts': lines(
    'interface First { id: string }',
    'export interface Second { id: string }',
  ),
  'packages/data/src/model/tools/default-shape.d.ts': lines(
    'interface First { id: string }',
    'export default interface Second { id: string }',
  ),
  'packages/data/src/model/tools/required.d.ts': lines(
    "import fs = require('node:fs');",
    'interface First { id: string }',
  ),
  'packages/data/src/model/tools/side.d.ts': lines("import './plain.ts';", 'type First = 1;'),
  'packages/data/src/model/tools/nested-export.d.ts': lines(
    IMPORT,
    'interface First { id: Other }',
    "declare module 'virtual' {",
    '  export {};',
    '}',
  ),
  'packages/shared/src/row.ts': lines(
    'type Row = string;',
    'const type = 1;',
    'export { type /* public */ Row };',
    'export { type /* public */ Row as Renamed };',
    'export {',
    '  type // why',
    '  Row as Lined,',
    '};',
    'export { type /* c */ as kind };',
    'export { /* lead */ type Row as Lead /* trail */ };',
    'export { type Row/* c */as Tight };',
  ),
  'packages/shared/src/commented.ts': lines(
    'type Row = string;',
    'const type = 1;',
    'export { type /* c */ as /* d */ kind };',
    'export {',
    '  type // a /*',
    '  as /* b */ other,',
    '};',
    'export { type /* c */ Row as /* d */ Two };',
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
  'packages/system/src/processes/types/kill.ts': lines(DECLARATION),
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
  'packages/data/src/queue/types/ambient.ts': lines(
    'export declare type Ambient = { id: string };',
  ),
  'packages/data/src/queue/types/listed.ts': lines(
    'type Listed = { id: string };',
    'export type { Listed };',
  ),
  'apps/backend/src/tools/start/types/start.ts': lines(DECLARATION),
  'apps/backend/src/apps/web/types/start.ts': lines(DECLARATION),
  'apps/backend/src/packages/data/src/queue/types/start.ts': lines(DECLARATION),
  'packages/data/src/queue/tools/named-type.ts': lines(
    'const type = 1;',
    'export { type as kind };',
    'export { type };',
    "export { type as other } from './both.ts';",
    "export { type as third, value } from './both.ts';",
  ),
  'packages/data/src/model/tools/closed.d.ts': lines(
    "import type { Other } from '../types/other.ts';",
    'interface Hidden { id: Other }',
    'export {};',
  ),
  'packages/data/src/model/tools/script.d.ts': lines(
    'interface ImportMetaEnv { readonly name: string }',
    'type Global = 1;',
  ),
  'packages/data/src/model/types/ambient.d.ts': lines(
    "import type { Other } from '../types/other.ts';",
    'interface Implicit { id: Other }',
  ),
  'packages/data/src/model/tools/plain.ts': lines(
    "import type { Other } from '../types/other.ts';",
    'interface Local { id: Other }',
    'export const value: Local | undefined = undefined;',
  ),
  'apps/web/src/app.d.ts': lines(
    'declare global { namespace App { interface Locals { name: string } } }',
    'export {};',
  ),
  'packages/data/src/model/tools/default-value.d.ts': lines(
    'interface First { id: string }',
    'declare const value: number;',
    'export default value;',
  ),
  'packages/data/src/model/tools/assigned.d.ts': lines(
    'interface First { id: string }',
    'declare const value: number;',
    'export = value;',
  ),
  'packages/data/src/model/tools/starred.d.ts': lines(
    'interface First { id: string }',
    "export * from './plain.ts';",
  ),
  'packages/data/src/model/tools/named-from.d.ts': lines(
    'interface First { id: string }',
    "export { value } from './plain.ts';",
  ),
  'packages/data/src/model/tools/alias.d.ts': lines(
    'declare namespace N { interface B { id: string } }',
    'import A = N.B;',
    'interface GlobalOne { id: string }',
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
  'packages/system/types/kill.ts:1',
  'packages/shared/src/schemas/settings.ts:1',
  'apps/backend/src/start.ts:1',
  'tools/lint/src/walk.ts:1',
  'apps/web/src/lib/tools/api.ts:1',
  'apps/web/src/routes/work/+page.ts:1',
  'apps/web/src/routes/work/tools/types/row.ts:1',
  'apps/web/src/routes/work/components/list.svelte:2',
  'packages/data/src/queue/tools/ambient.ts:1',
  'packages/data/src/queue/tools/ambient.ts:2',
  'packages/data/src/queue/tools/ambient.ts:3',
  'packages/shared/src/ambient.d.ts:1',
  'packages/data/src/queue/tools/listed.ts:3',
  'packages/data/src/queue/tools/listed.ts:3',
  'apps/backend/src/packages/data/src/start.ts:1',
  'packages/data/src/queue/tools/lint/types/row.ts:1',
  'packages/data/src/model/tools/ambient.d.ts:2',
  'packages/data/src/model/tools/ambient.d.ts:3',
  'packages/data/src/model/tools/ambient.d.ts:4',
  'packages/data/src/model/tools/made.d.ts:2',
  'packages/data/src/model/tools/global-name.d.ts:2',
  'packages/data/src/model/tools/beside.d.ts:1',
  'packages/data/src/model/tools/beside.d.ts:2',
  'packages/data/src/model/tools/default-shape.d.ts:1',
  'packages/data/src/model/tools/default-shape.d.ts:2',
  'packages/data/src/model/tools/required.d.ts:2',
  'packages/data/src/model/tools/side.d.ts:2',
  'packages/data/src/model/tools/nested-export.d.ts:2',
  'packages/shared/src/row.ts:3',
  'packages/shared/src/row.ts:4',
  'packages/shared/src/row.ts:6',
  'packages/shared/src/row.ts:10',
  'packages/shared/src/row.ts:11',
  'packages/shared/src/commented.ts:8',
];

// No file of this tree re-exports a type, so a re-export message here is a declaration misread.
const EXPECTED: Places = { declared: [...DECLARED_CAUGHT].sort(), reexported: [] };

function placesOf(parent?: string): Places {
  const places: Places = { declared: [], reexported: [] };
  for (const diagnostic of lintTree(FILES, parent)) {
    const place = `${diagnostic.path}:${diagnostic.line}`;
    if (diagnostic.message === DECLARED_MESSAGE) {
      places.declared.push(place);
    }
    if (diagnostic.message === REEXPORTED_MESSAGE) {
      places.reexported.push(place);
    }
  }
  places.declared.sort();
  places.reexported.sort();
  return places;
}

let places: Places = { declared: [], reexported: [] };

beforeAll(() => {
  places = placesOf();
}, LINT_TREE_TIMEOUT_MS);

// Exact comparisons prove both halves: every caught line is reported with its message, and no
// line of a file that keeps the rule is.
test('the plugins report exactly the exported types declared outside a types folder', () => {
  expect(places).toEqual(EXPECTED);
});

test('the plugins report the same types when the repository lies below types/clone', {
  timeout: LINT_TREE_TIMEOUT_MS,
}, () => {
  expect(placesOf('types/clone')).toEqual(EXPECTED);
});
