import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkFilesPerFolder } from './checks/files-per-folder.ts';
import { checkLayoutNames } from './checks/layout-names.ts';
import { checkMiddleDot } from './checks/middle-dot.ts';
import { checkModuleBoundary } from './checks/module-boundary.ts';
import { checkPageImports } from './checks/page-imports.ts';
import { checkRoleImports } from './checks/role-imports.ts';
import { checkShellAccess } from './checks/shell-access.ts';
import { checkSvelteLength } from './checks/svelte-length.ts';
import type { Repository, Violation } from './types/repository.ts';

const WALKED_FOLDERS = ['apps', 'packages', 'tools'];

// Installed packages: the name is npm's, so no part or page carries it.
const INSTALLED_PACKAGES = 'node_modules';

// Tool output, by its exact place. A part or a page of the same name lies elsewhere and is walked.
const GENERATED_FOLDERS = [
  'apps/web/.svelte-kit',
  'apps/web/.yapyak',
  'apps/web/build',
  'apps/shell/target',
  'apps/shell/gen',
];

const CHECKS: ReadonlyArray<(repository: Repository) => Violation[]> = [
  checkFilesPerFolder,
  checkLayoutNames,
  checkPageImports,
  checkModuleBoundary,
  checkRoleImports,
  checkShellAccess,
  checkSvelteLength,
  checkMiddleDot,
];

// The walk reads the disk, not git, so it works in a plain copy of the repository too.
export function readRepository(root: string): Repository {
  const paths: string[] = [];
  for (const folder of WALKED_FOLDERS) {
    collectFiles(root, folder, paths);
  }
  paths.sort();
  return {
    paths,
    read: (path) => readFileSync(join(root, path), 'utf8'),
  };
}

export function checkRepository(repository: Repository): Violation[] {
  const violations: Violation[] = [];
  for (const check of CHECKS) {
    violations.push(...check(repository));
  }
  return violations;
}

function collectFiles(root: string, folder: string, paths: string[]): void {
  const entries = readdirSync(join(root, folder), { withFileTypes: true });
  for (const entry of entries) {
    const path = `${folder}/${entry.name}`;
    if (entry.isFile()) {
      paths.push(path);
      continue;
    }
    const isWalked = entry.isDirectory() && !isSkippedFolder(path, entry.name);
    if (isWalked) {
      collectFiles(root, path, paths);
    }
  }
}

function isSkippedFolder(path: string, name: string): boolean {
  return name === INSTALLED_PACKAGES || GENERATED_FOLDERS.includes(path);
}
