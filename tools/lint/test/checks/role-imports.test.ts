import { expect, test } from 'vitest';
import { checkRoleImports } from '../../src/checks/role-imports.ts';
import type { Violation } from '../../src/types/repository.ts';
import { repositoryOf } from '../repository-of.ts';

const TOOLS_MESSAGE =
  'A file in tools/ touches nothing itself: a module of the operating system, the database or a model SDK is imported in system/, store/ or clients/.';
const TEST_PART_MESSAGE = 'Only a file in a test/ folder imports a test-* part.';

// The check reads the name of each package of parts from its manifest.
const MANIFESTS = {
  'packages/data/package.json': '{ "name": "@mythori/data" }',
  'packages/machine/package.json': '{ "name": "@mythori/machine" }',
  'packages/system/package.json': '{ "name": "@mythori/system" }',
};

const TOOL = 'packages/data/src/queue/tools/claim.ts';

// One import a line, so that the line of a violation names its import.
const TOUCHING_IMPORTS = [
  "import { spawn } from 'node:child_process';",
  "import { readFileSync } from 'node:fs';",
  "import { readFileSync as read } from 'fs';",
  "import { readFile } from 'node:fs/promises';",
  "import { connect } from 'node:net';",
  "import { request } from 'node:http';",
  "import { get } from 'node:https';",
  "import { connect as connectHttp2 } from 'node:http2';",
  "import { connect as connectTls } from 'node:tls';",
  "import { createSocket } from 'node:dgram';",
  "import { Worker } from 'node:worker_threads';",
  "import cluster from 'node:cluster';",
  "import { setPriority } from 'node:os';",
  "import { cpus } from 'os';",
  "import { kill } from 'node:process';",
  "import { exit } from 'process';",
  "import type { Server } from 'node:http';",
  "const net = await import('node:net');",
  "const tls = require('tls');",
  "import pg from 'pg';",
  "import { DatabaseSync } from 'node:sqlite';",
  "import type { StatementSync } from 'node:sqlite';",
  "export { constants } from 'node:sqlite';",
  "const sqlite = await import('node:sqlite');",
  "const { backup } = require('node:sqlite');",
  "import { eq } from 'drizzle-orm';",
  "import { drizzle } from 'drizzle-orm/node-postgres';",
  "import { generateText } from 'ai';",
  "import { MockLanguageModelV2 } from 'ai/test';",
  "import { createOpenAI } from '@ai-sdk/openai';",
];

// A name is compared whole: a package that only begins like a banned one is another package.
const HARMLESS_IMPORTS = [
  "import { DrizzleError } from 'drizzle-orm/errors';",
  "import { join } from 'node:path';",
  "import { randomUUID } from 'node:crypto';",
  "import { copy } from 'fs-extra';",
  "import Pool from 'pg-pool';",
  // Node's own module has no name without the prefix: this is the npm package.
  "import { open } from 'sqlite';",
  "import { cpu } from 'os-utils';",
  "import nextTick from 'process-nextick-args';",
  "import { tool } from '@ai-sdk-extra/x';",
  "import { readList } from './fs.ts';",
];

const FS_IMPORT = "import { readFileSync } from 'node:fs';\n";

const TOOLS_FILES: Record<string, string> = {
  ...MANIFESTS,
  [TOOL]: `${[...TOUCHING_IMPORTS, ...HARMLESS_IMPORTS].join('\n')}\n`,
  // A tools/ folder of any package and at any depth is checked, the interface's too.
  'apps/backend/src/tools/x.ts': FS_IMPORT,
  'packages/shared/src/tools/x.ts': FS_IMPORT,
  'tools/lint/src/tools/x.ts': FS_IMPORT,
  'packages/machine/src/data-link/tools/sub/deep.ts': FS_IMPORT,
  'apps/web/src/lib/tools/api/client.ts': FS_IMPORT,
  // A file of another role, a test and a file outside src/ may import it.
  'packages/data/src/queue/system/files.ts': FS_IMPORT,
  'packages/data/src/queue/system/priority.ts': "import { setPriority } from 'node:os';\n",
  'packages/data/src/queue/store/claim.ts': FS_IMPORT,
  'packages/data/src/queue/clients/x.ts': FS_IMPORT,
  'packages/data/src/queue/test/tools/claim.test.ts': FS_IMPORT,
  'packages/data/src/tools/system/run.ts': FS_IMPORT,
  'tools/lint/src/repository.ts': FS_IMPORT,
  'apps/backend/test/tools/x.test.ts': FS_IMPORT,
  'packages/machine/src/data-folder/test/denied-folder.ts':
    "import { spawn } from 'node:child_process';\n",
  // A tool may import what touches nothing, and the system/ code of its part.
  'packages/machine/src/data-folder/tools/check-folder.ts':
    "import { join } from 'node:path';\nimport { writeProbe } from '../system/folder-write.ts';\n",
};

const TOOLS_CAUGHT: Violation[] = [
  ...TOUCHING_IMPORTS.map((_, index) => ({ path: TOOL, line: index + 1, message: TOOLS_MESSAGE })),
  { path: 'apps/backend/src/tools/x.ts', line: 1, message: TOOLS_MESSAGE },
  { path: 'packages/shared/src/tools/x.ts', line: 1, message: TOOLS_MESSAGE },
  { path: 'tools/lint/src/tools/x.ts', line: 1, message: TOOLS_MESSAGE },
  { path: 'packages/machine/src/data-link/tools/sub/deep.ts', line: 1, message: TOOLS_MESSAGE },
  { path: 'apps/web/src/lib/tools/api/client.ts', line: 1, message: TOOLS_MESSAGE },
];

const TEST_PARTS_FILES: Record<string, string> = {
  ...MANIFESTS,
  'packages/data/src/queue/store/claim.ts': [
    "import { openTestDatabase } from '../../test-database/index.ts';",
    // Only a part whose name begins with test- is a test part, and only in this repository.
    "import { helper } from '../../testing/index.ts';",
    "import { other } from '@mythori/data-extra/test-x/index.ts';",
    "import { utility } from 'some-lib/test-utils';",
  ].join('\n'),
  'packages/data/src/queue/index.ts': "export * from '../test-stream/index.ts';\n",
  'apps/backend/src/app.ts': "import { startStub } from '@mythori/data/test-service/index.ts';\n",
  'packages/machine/src/data-link/clients/hello.ts':
    "import { testLink } from '@mythori/machine/src/test-link/index.ts';\n",
  // One test part does not import another.
  'packages/data/src/test-service/system/service-stub.ts':
    "import { openTestDatabase } from '../../test-database/index.ts';\n",
  // A file in a test/ folder may, and so may a file of the same test part.
  'packages/data/src/queue/test/store/claim.test.ts':
    "import { openTestDatabase } from '../../../test-database/index.ts';\n",
  'packages/data/src/queue/test/queue-database.ts':
    "import { openTestDatabase } from '../../test-database/index.ts';\n",
  'apps/backend/test/app.test.ts':
    "import { startStub } from '@mythori/data/test-service/index.ts';\n",
  'packages/data/src/test-database/index.ts':
    "export { openTestDatabase } from './system/open-test-database.ts';\n",
};

const TEST_PARTS_CAUGHT: Violation[] = [
  { path: 'packages/data/src/queue/store/claim.ts', line: 1, message: TEST_PART_MESSAGE },
  { path: 'packages/data/src/queue/index.ts', line: 1, message: TEST_PART_MESSAGE },
  { path: 'apps/backend/src/app.ts', line: 1, message: TEST_PART_MESSAGE },
  { path: 'packages/machine/src/data-link/clients/hello.ts', line: 1, message: TEST_PART_MESSAGE },
  {
    path: 'packages/data/src/test-service/system/service-stub.ts',
    line: 1,
    message: TEST_PART_MESSAGE,
  },
];

function byPlace(left: Violation, right: Violation): number {
  return left.path.localeCompare(right.path) || (left.line ?? 0) - (right.line ?? 0);
}

// An exact comparison proves both halves: every banned import is reported once, with its line,
// and no allowed one is.
test('the check reports exactly the imports a file in tools/ may not make', () => {
  const violations = checkRoleImports(repositoryOf(TOOLS_FILES));
  expect(violations.sort(byPlace)).toEqual([...TOOLS_CAUGHT].sort(byPlace));
});

test('the check reports exactly the imports of a test part outside a test/ folder', () => {
  const violations = checkRoleImports(repositoryOf(TEST_PARTS_FILES));
  expect(violations.sort(byPlace)).toEqual([...TEST_PARTS_CAUGHT].sort(byPlace));
});
