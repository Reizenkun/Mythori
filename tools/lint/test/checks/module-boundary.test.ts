import { expect, test } from 'vitest';
import { checkModuleBoundary } from '../../src/checks/module-boundary.ts';
import { repositoryOf } from '../repository-of.ts';

const MESSAGE =
  'data and machine do not import each other: they talk by requests and a stream of events.';
const SYSTEM_MESSAGE =
  'system imports no other package of the repository: it holds only code of the operating system.';
const INTERFACE_MESSAGE =
  'The interface does not import system: code of the operating system stays in the backend.';

const FILES = {
  'packages/data/package.json': '{ "name": "@mythori/data" }',
  'packages/machine/package.json': '{ "name": "@mythori/machine" }',
  'packages/system/package.json': '{ "name": "@mythori/system" }',
  'packages/data/src/queue/index.ts': [
    "import { spawn } from '@mythori/machine';",
    "import type { Tool } from '@mythori/machine/tools';",
    "import { claim } from './store/claim.ts';",
    "import { schema } from '@mythori/shared';",
    "import { extra } from '@mythori/machine-extra';",
    "import { x } from '../../../machine/src/x.ts';",
    "import { spawn } from /* reason */ '@mythori/machine';",
    '',
  ].join('\n'),
  'packages/machine/src/spawn/index.ts': [
    "import { claim } from '@mythori/data';",
    "const queue = await import('@mythori/data/queue');",
    "import { schema } from '@mythori/shared/schema';",
    "import { y } from '../../../data/src/queue/index.ts';",
    '',
  ].join('\n'),
  'packages/machine/vite.config.ts': "import { claim } from '@mythori/data';\n",
  'packages/data/src/queue/tools/view.tsx': "import { run } from '@mythori/machine';\n",
  'packages/machine/src/spawn/index.cjs': "const data = require('../../../data/package.json');\n",
  // system reaches no other package, by its scope's names or by a path out of its folder.
  'packages/system/src/processes/system/run.ts': [
    "import { schema } from '@mythori/shared/schemas/api.ts';",
    "import { claim } from '@mythori/data';",
    "import { extra } from '@mythori/system-extra';",
    "import { x } from '../../../../machine/src/x.ts';",
    "import { app } from '../../../../../apps/backend/src/app.ts';",
    "import { start } from './start.ts';",
    "import { stopTree } from '@mythori/system/processes/index.ts';",
    "import { spawn } from 'node:child_process';",
    '',
  ].join('\n'),
  // The interface reaches nothing of system; a package that only begins like it is another.
  'apps/web/src/lib/tools/api/client.ts': [
    "import { stopTree } from '@mythori/system/processes/index.ts';",
    "import { extra } from '@mythori/system-extra';",
    "import { schema } from '@mythori/shared/schemas/api.ts';",
    '',
  ].join('\n'),
  'apps/web/src/routes/work/+page.svelte': [
    '<script lang="ts">',
    "  import { stopTree } from '@mythori/system';",
    '</script>',
    '',
  ].join('\n'),
  'apps/web/src/lib/tools/processes.ts':
    "import { stopTree } from '../../../../../packages/system/src/processes/index.ts';\n",
  // The backend's modules import system.
  'packages/data/src/database/system/server.ts':
    "import { stopTree } from '@mythori/system/processes/index.ts';\n",
  'apps/backend/src/app.ts': "import { stopTree } from '@mythori/system/processes/index.ts';\n",
};

test('each import across a boundary of the modules is reported with its line', () => {
  const violations = checkModuleBoundary(repositoryOf(FILES));
  expect(violations).toEqual([
    { path: 'packages/data/src/queue/index.ts', line: 1, message: MESSAGE },
    { path: 'packages/data/src/queue/index.ts', line: 2, message: MESSAGE },
    { path: 'packages/data/src/queue/index.ts', line: 6, message: MESSAGE },
    { path: 'packages/data/src/queue/index.ts', line: 7, message: MESSAGE },
    { path: 'packages/data/src/queue/tools/view.tsx', line: 1, message: MESSAGE },
    { path: 'packages/machine/src/spawn/index.ts', line: 1, message: MESSAGE },
    { path: 'packages/machine/src/spawn/index.ts', line: 2, message: MESSAGE },
    { path: 'packages/machine/src/spawn/index.ts', line: 4, message: MESSAGE },
    { path: 'packages/machine/vite.config.ts', line: 1, message: MESSAGE },
    { path: 'packages/machine/src/spawn/index.cjs', line: 1, message: MESSAGE },
    { path: 'packages/system/src/processes/system/run.ts', line: 1, message: SYSTEM_MESSAGE },
    { path: 'packages/system/src/processes/system/run.ts', line: 2, message: SYSTEM_MESSAGE },
    { path: 'packages/system/src/processes/system/run.ts', line: 3, message: SYSTEM_MESSAGE },
    { path: 'packages/system/src/processes/system/run.ts', line: 4, message: SYSTEM_MESSAGE },
    { path: 'packages/system/src/processes/system/run.ts', line: 5, message: SYSTEM_MESSAGE },
    { path: 'apps/web/src/lib/tools/api/client.ts', line: 1, message: INTERFACE_MESSAGE },
    { path: 'apps/web/src/routes/work/+page.svelte', line: 2, message: INTERFACE_MESSAGE },
    { path: 'apps/web/src/lib/tools/processes.ts', line: 1, message: INTERFACE_MESSAGE },
  ]);
});
