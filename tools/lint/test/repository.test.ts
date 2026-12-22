import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { checkRepository, readRepository } from '../src/repository.ts';
import config from '../vitest.config.ts';
import { repositoryOf } from './repository-of.ts';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

// The module boundary and the import bans read the name of each package from its manifest.
const MODULE_MANIFESTS = {
  'packages/data/package.json': '{ "name": "@mythori/data" }',
  'packages/machine/package.json': '{ "name": "@mythori/machine" }',
  'packages/system/package.json': '{ "name": "@mythori/system" }',
};

// Its tests start no process, and it keeps vitest's own limits.
const KEEPS_VITEST_LIMITS = ['apps/web'];
const VITEST_CONFIG = 'vitest.config.ts';

function inTree<T>(files: Record<string, string>, use: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'mythori-repository-'));
  try {
    for (const [path, content] of Object.entries(files)) {
      const filePath = join(root, path);
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, content);
    }
    return use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function isMissing(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false }) === undefined;
}

function readJson(path: string) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** The folders of the workspaces whose test script runs vitest, as paths from the root. */
function vitestWorkspaces(): string[] {
  const { workspaces }: { workspaces: string[] } = readJson(join(REPOSITORY_ROOT, 'package.json'));
  const folders: string[] = [];
  for (const pattern of workspaces) {
    const parent = /^([^*/]+)\/\*$/.exec(pattern)?.[1];
    if (parent === undefined) {
      throw new Error(`The workspace pattern ${pattern} is not <folder>/*`);
    }
    for (const name of readdirSync(join(REPOSITORY_ROOT, parent))) {
      const manifestPath = join(REPOSITORY_ROOT, parent, name, 'package.json');
      // A folder without a manifest is no workspace: the shell is built by cargo alone.
      if (isMissing(manifestPath)) {
        continue;
      }
      const manifest: { scripts?: { test?: string } } = readJson(manifestPath);
      if (/\bvitest\b/.test(manifest.scripts?.test ?? '')) {
        folders.push(`${parent}/${name}`);
      }
    }
  }
  return folders.sort();
}

test('the reader walks apps, packages and tools and skips only node_modules and the generated folders', () => {
  const files = {
    'apps/shell/target/debug/build/script.js': '',
    'apps/shell/gen/schemas/schema.json': '{}',
    'apps/shell/src/main.rs': '',
    'apps/web/src/app.ts': 'app',
    'apps/web/.gitignore': 'ignore',
    'apps/web/.svelte-kit/output/server.js': '',
    'apps/web/build/index.js': '',
    'apps/web/src/routes/build/+page.svelte': '',
    'apps/web/src/lib/.hidden/x.ts': '',
    'packages/data/dist/index.js': '',
    'packages/data/node_modules/zod/index.js': '',
    'packages/data/src/queue/node_modules/x/index.js': '',
    'packages/data/src/queue/.cache/x.ts': '',
    'packages/machine/src/build/helpers.ts': '',
    'tools/sandbox/target/debug/main.js': '',
    'tools/lint/package.json': '{}',
    'docs/readme.ts': '',
  };
  inTree(files, (root) => {
    const repository = readRepository(root);
    expect(repository.paths).toEqual([
      'apps/shell/src/main.rs',
      'apps/web/.gitignore',
      'apps/web/src/app.ts',
      'apps/web/src/lib/.hidden/x.ts',
      'apps/web/src/routes/build/+page.svelte',
      'packages/data/dist/index.js',
      'packages/data/src/queue/.cache/x.ts',
      'packages/machine/src/build/helpers.ts',
      'tools/lint/package.json',
      'tools/sandbox/target/debug/main.js',
    ]);
    expect(repository.read('apps/web/src/app.ts')).toBe('app');
  });
});

// A folder named like tool output is still a part, a page or a folder of one, and is checked.
test('the checks see a part, a page and a folder named like tool output or with a leading dot', () => {
  const crowded = Array.from({ length: 9 }, (_, i) => [
    `packages/machine/src/build/tools/file-${i}.ts`,
    '',
  ]);
  const files = {
    ...Object.fromEntries(crowded),
    ...MODULE_MANIFESTS,
    'packages/machine/src/build/helpers.ts': '',
    'apps/web/src/routes/build/helpers.ts': '',
    'packages/data/src/queue/.cache/x.ts': '',
    'apps/web/src/lib/.hidden/x.ts': '',
    'tools/lint/package.json': '{}',
  };
  const paths = inTree(files, (root) => {
    const violations = checkRepository(readRepository(root));
    return violations.map((violation) => violation.path).sort();
  });
  expect(paths).toEqual([
    'apps/web/src/lib/.hidden',
    'apps/web/src/routes/build',
    'packages/data/src/queue/.cache',
    'packages/machine/src/build/helpers.ts',
    'packages/machine/src/build/tools',
  ]);
});

test('the reader lists the real tree and nothing below node_modules', () => {
  const { paths } = readRepository(REPOSITORY_ROOT);
  expect(paths).toContain('tools/lint/package.json');
  const installed = paths.filter((path) => path.split('/').includes('node_modules'));
  expect(installed).toEqual([]);
});

// The real tree breaks no rule, so it cannot show that a check is left out of the list.
test('the repository check runs every check', () => {
  const crowded = Array.from({ length: 9 }, (_, i) => [
    `packages/shared/src/schemas/file-${i}.ts`,
    '',
  ]);
  const files = {
    ...Object.fromEntries(crowded),
    ...MODULE_MANIFESTS,
    'apps/web/src/lib/index.ts': '',
    'apps/web/src/routes/work/+page.ts': "import '../settings/+page.ts';\n",
    'packages/data/src/queue/index.ts': "import '@mythori/machine';\n",
    'packages/data/src/queue/tools/claim.ts': "import 'node:fs';\n",
    'apps/web/src/lib/tools/api.ts': "import '@tauri-apps/api';\n",
    'apps/web/src/lib/components/long.svelte': '<p>long</p>\n'.repeat(301),
    'apps/web/src/lib/tools/label.ts': "export const label = 'a · b';\n",
  };
  const violations = checkRepository(repositoryOf(files));
  expect(violations.map((violation) => violation.path)).toEqual([
    'packages/shared/src/schemas',
    'apps/web/src/lib/index.ts',
    'apps/web/src/routes/work/+page.ts',
    'packages/data/src/queue/index.ts',
    'packages/data/src/queue/tools/claim.ts',
    'apps/web/src/lib/tools/api.ts',
    'apps/web/src/lib/components/long.svelte',
    'apps/web/src/lib/tools/label.ts',
  ]);
});

// The top of every src/ the layout names is checked, a package of parts too.
test('the repository check reports a stray file at the top of each src/', () => {
  const strays = [
    'apps/backend/src/stray',
    'apps/shell/src/stray',
    'packages/data/src/stray',
    'packages/machine/src/stray',
    'packages/shared/src/stray',
    'packages/system/src/stray',
    'tools/lint/src/stray',
  ];
  const files = { ...Object.fromEntries(strays.map((path) => [path, ''])), ...MODULE_MANIFESTS };
  const violations = checkRepository(repositoryOf(files));
  expect(violations.map((violation) => violation.path).sort()).toEqual(strays);
});

test('the repository meets its own checks', () => {
  const violations = checkRepository(readRepository(REPOSITORY_ROOT));
  const report = violations.map((violation) => {
    const place = violation.line === undefined ? '' : `:${violation.line}`;
    return `${violation.path}${place}: ${violation.message}`;
  });
  expect(report).toEqual([]);
});

test('a test that names no limit gets the one this package configures', ({ task }) => {
  expect(config.test?.hookTimeout).toBe(config.test?.testTimeout);
  expect(
    task.timeout,
    'a limit passed on the command line replaces the default, and this test then fails',
  ).toBe(config.test?.testTimeout);
});

test('every package that runs vitest holds the same configuration', () => {
  const folders = vitestWorkspaces().filter((folder) => !KEEPS_VITEST_LIMITS.includes(folder));
  expect(folders).toContain('tools/lint');
  const expected = readFileSync(join(REPOSITORY_ROOT, 'tools/lint', VITEST_CONFIG), 'utf8');
  const others = folders.filter((folder) => {
    const path = join(REPOSITORY_ROOT, folder, VITEST_CONFIG);
    return isMissing(path) || readFileSync(path, 'utf8') !== expected;
  });
  expect(others).toEqual([]);
});
