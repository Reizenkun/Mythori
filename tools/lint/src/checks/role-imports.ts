import { posix } from 'node:path';
import { importSpecifiers, resolveSpecifier } from '../tools/imports.ts';
import { isInTestFolder, PART_ROOTS, roleOf } from '../tools/layout.ts';
import { packageName } from '../tools/package-name.ts';
import type { Repository, Violation } from '../types/repository.ts';

interface PartPackage {
  /** The package's src/ folder, which holds its parts. */
  root: string;
  /** The name an import gives the package. */
  name: string;
}

const SCRIPT = /\.(?:[cm]?[jt]sx?|svelte)$/;
const TOOLS_ROLE = 'tools';

// The modules through which code touches the machine, the database or a model service.
const NODE_PREFIX = 'node:';
const OPERATING_SYSTEM_MODULES = [
  'child_process',
  'fs',
  'fs/promises',
  'net',
  'http',
  'https',
  'http2',
  'tls',
  'dgram',
  'worker_threads',
  'cluster',
  'os',
  'process',
];
// Node's own SQLite has no name without the prefix: plain sqlite is another package.
const DATABASE_AND_MODEL_MODULES = ['pg', 'node:sqlite', 'drizzle-orm', 'ai'];
const MODEL_SDK_SCOPE = '@ai-sdk/';

// drizzle-orm's error classes touch nothing: a tool may tell a database error by them.
const HARMLESS_ENTRY = 'drizzle-orm/errors';

const TEST_PART_PREFIX = 'test-';
const SOURCE_PREFIX = 'src/';

const TOOLS_MESSAGE =
  'A file in tools/ touches nothing itself: a module of the operating system, the database or a model SDK is imported in system/, store/ or clients/.';
const TEST_PART_MESSAGE = 'Only a file in a test/ folder imports a test-* part.';

export function checkRoleImports(repository: Repository): Violation[] {
  const partPackages = PART_ROOTS.map((root) => ({
    root,
    name: packageName(repository, posix.dirname(root)),
  }));
  const violations: Violation[] = [];
  for (const path of repository.paths) {
    if (SCRIPT.test(path)) {
      violations.push(...bannedImports(path, repository.read(path), partPackages));
    }
  }
  return violations;
}

function bannedImports(
  path: string,
  text: string,
  partPackages: readonly PartPackage[],
): Violation[] {
  const isTool = roleOf(path) === TOOLS_ROLE;
  const isOutsideTests = !isInTestFolder(path);
  const violations: Violation[] = [];
  for (const { specifier, line } of importSpecifiers(text)) {
    if (isTool && touchesSomething(specifier)) {
      violations.push({ path, line, message: TOOLS_MESSAGE });
    }
    if (isOutsideTests && reachesOtherTestPart(path, specifier, partPackages)) {
      violations.push({ path, line, message: TEST_PART_MESSAGE });
    }
  }
  return violations;
}

// A name is compared whole, so fs-extra and pg-pool are other packages.
function touchesSomething(specifier: string): boolean {
  if (specifier === HARMLESS_ENTRY) {
    return false;
  }
  const withoutPrefix = specifier.startsWith(NODE_PREFIX)
    ? specifier.slice(NODE_PREFIX.length)
    : specifier;
  const isOperatingSystem = OPERATING_SYSTEM_MODULES.includes(withoutPrefix);
  const isDatabaseOrModel = DATABASE_AND_MODEL_MODULES.some(
    (name) => specifier === name || specifier.startsWith(`${name}/`),
  );
  return isOperatingSystem || isDatabaseOrModel || specifier.startsWith(MODEL_SDK_SCOPE);
}

// A file of the test part itself may import it.
function reachesOtherTestPart(
  fromPath: string,
  specifier: string,
  partPackages: readonly PartPackage[],
): boolean {
  const target = resolveSpecifier(fromPath, specifier) ?? pathInPackage(specifier, partPackages);
  if (target === undefined) {
    return false;
  }
  const testPart = testPartOf(target);
  return testPart !== undefined && !fromPath.startsWith(`${testPart}/`);
}

// An import by name reaches into the package's src/, written with src/ or without it.
function pathInPackage(
  specifier: string,
  partPackages: readonly PartPackage[],
): string | undefined {
  for (const { root, name } of partPackages) {
    const prefix = `${name}/`;
    if (!specifier.startsWith(prefix)) {
      continue;
    }
    const inPackage = specifier.slice(prefix.length);
    const inSource = inPackage.startsWith(SOURCE_PREFIX)
      ? inPackage.slice(SOURCE_PREFIX.length)
      : inPackage;
    return `${root}/${inSource}`;
  }
  return undefined;
}

// The folder of the test part a path lies in, such as packages/data/src/test-database.
function testPartOf(path: string): string | undefined {
  const root = PART_ROOTS.find((candidate) => path.startsWith(`${candidate}/`));
  if (root === undefined) {
    return undefined;
  }
  const part = path.slice(root.length + 1).split('/')[0];
  if (part === undefined || !part.startsWith(TEST_PART_PREFIX)) {
    return undefined;
  }
  return `${root}/${part}`;
}
