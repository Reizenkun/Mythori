import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { checkRepository, readRepository } from '../src/repository.ts';
import { repositoryOf } from './checks/repository-of.ts';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function writeTree(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const filePath = join(root, path);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
  }
}

test('the reader walks apps, packages and tools and skips installed packages and build output', () => {
  const root = mkdtempSync(join(tmpdir(), 'mythori-repository-'));
  try {
    writeTree(root, {
      'apps/web/src/app.ts': 'app',
      'apps/web/.gitignore': 'ignore',
      'apps/web/.svelte-kit/output/server.js': '',
      'apps/web/build/index.js': '',
      'packages/data/dist/index.js': '',
      'packages/data/node_modules/zod/index.js': '',
      'tools/sandbox/target/debug/main.js': '',
      'tools/lint/package.json': '{}',
      'docs/readme.ts': '',
    });
    const repository = readRepository(root);
    expect(repository.paths).toEqual([
      'apps/web/.gitignore',
      'apps/web/src/app.ts',
      'tools/lint/package.json',
    ]);
    expect(repository.read('apps/web/src/app.ts')).toBe('app');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the reader lists the real tree and nothing below node_modules', () => {
  const { paths } = readRepository(REPOSITORY_ROOT);
  expect(paths).toContain('tools/lint/package.json');
  const installed = paths.filter((path) => path.split('/').includes('node_modules'));
  expect(installed).toEqual([]);
});

// The real tree breaks no rule, so it cannot show that a check is left out of the list.
test('the repository check runs the check of names at the top of src/lib', () => {
  const violations = checkRepository(repositoryOf({ 'apps/web/src/lib/index.ts': '' }));
  expect(violations.map((violation) => violation.path)).toEqual(['apps/web/src/lib/index.ts']);
});

test('the repository meets its own checks', () => {
  const violations = checkRepository(readRepository(REPOSITORY_ROOT));
  const report = violations.map((violation) => {
    const place = violation.line === undefined ? '' : `:${violation.line}`;
    return `${violation.path}${place}: ${violation.message}`;
  });
  expect(report).toEqual([]);
});
