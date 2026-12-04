import { expect, test } from 'vitest';
import { checkModuleBoundary } from '../../src/checks/module-boundary.ts';
import { repositoryOf } from '../repository-of.ts';

const MESSAGE =
  'data and machine do not import each other: they talk by requests and a stream of events.';

const FILES = {
  'packages/data/package.json': '{ "name": "@mythori/data" }',
  'packages/machine/package.json': '{ "name": "@mythori/machine" }',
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
};

test('each import of the other module is reported with its line, both ways', () => {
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
  ]);
});
