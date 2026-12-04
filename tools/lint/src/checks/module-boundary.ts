import { importSpecifiers, resolveSpecifier } from '../tools/imports.ts';
import type { Repository, Violation } from '../types/repository.ts';

interface Module {
  folder: string;
  name: string;
}

// data may live on a server while machine stays on the user's computer, so neither imports
// the other: they talk only by requests and a stream of events.
const MODULE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['data', 'machine'],
  ['machine', 'data'],
];

const MODULE_SCRIPT = /\.[cm]?[jt]sx?$/;

const MESSAGE =
  'data and machine do not import each other: they talk by requests and a stream of events.';

export function checkModuleBoundary(repository: Repository): Violation[] {
  const violations: Violation[] = [];
  for (const [module, other] of MODULE_PAIRS) {
    const otherModule = { folder: `packages/${other}/`, name: packageName(repository, other) };
    for (const path of repository.paths) {
      const isModuleScript = path.startsWith(`packages/${module}/`) && MODULE_SCRIPT.test(path);
      if (isModuleScript) {
        violations.push(...importsOfModule(path, repository.read(path), otherModule));
      }
    }
  }
  return violations;
}

function importsOfModule(path: string, text: string, module: Module): Violation[] {
  const violations: Violation[] = [];
  for (const { specifier, line } of importSpecifiers(text)) {
    if (reachesModule(path, specifier, module)) {
      violations.push({ path, line, message: MESSAGE });
    }
  }
  return violations;
}

function reachesModule(fromPath: string, specifier: string, module: Module): boolean {
  const isPackageImport = specifier === module.name || specifier.startsWith(`${module.name}/`);
  if (isPackageImport) {
    return true;
  }
  const target = resolveSpecifier(fromPath, specifier);
  if (target === undefined) {
    return false;
  }
  return target.startsWith(module.folder);
}

function packageName(repository: Repository, module: string): string {
  const manifestPath = `packages/${module}/package.json`;
  const manifest = JSON.parse(repository.read(manifestPath)) as { name?: unknown };
  if (typeof manifest.name !== 'string') {
    throw new Error(`${manifestPath} names no package`);
  }
  return manifest.name;
}
