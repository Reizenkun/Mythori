import { importSpecifiers, resolveSpecifier } from '../tools/imports.ts';
import { isInterfaceSource } from '../tools/layout.ts';
import { packageName } from '../tools/package-name.ts';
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

// system holds the code of the operating system that both modules need: it imports no other
// package of the repository, and the interface does not import it.
const SYSTEM_FOLDER = 'packages/system';

const MODULE_SCRIPT = /\.[cm]?[jt]sx?$/;

const MESSAGE =
  'data and machine do not import each other: they talk by requests and a stream of events.';
const SYSTEM_MESSAGE =
  'system imports no other package of the repository: it holds only code of the operating system.';
const INTERFACE_MESSAGE =
  'The interface does not import system: code of the operating system stays in the backend.';

export function checkModuleBoundary(repository: Repository): Violation[] {
  const violations: Violation[] = [];
  for (const [module, other] of MODULE_PAIRS) {
    const otherFolder = `packages/${other}`;
    const otherModule = { folder: `${otherFolder}/`, name: packageName(repository, otherFolder) };
    for (const path of repository.paths) {
      const isModuleScript = path.startsWith(`packages/${module}/`) && MODULE_SCRIPT.test(path);
      if (isModuleScript) {
        violations.push(...importsOfModule(path, repository.read(path), otherModule, MESSAGE));
      }
    }
  }
  violations.push(...checkSystem(repository));
  return violations;
}

function checkSystem(repository: Repository): Violation[] {
  const system = { folder: `${SYSTEM_FOLDER}/`, name: packageName(repository, SYSTEM_FOLDER) };
  const violations: Violation[] = [];
  for (const path of repository.paths) {
    const isSystemScript = path.startsWith(system.folder) && MODULE_SCRIPT.test(path);
    if (isSystemScript) {
      violations.push(...importsOutsideSystem(path, repository.read(path), system));
    }
    if (isInterfaceSource(path)) {
      violations.push(...importsOfModule(path, repository.read(path), system, INTERFACE_MESSAGE));
    }
  }
  return violations;
}

function importsOfModule(path: string, text: string, module: Module, message: string): Violation[] {
  const violations: Violation[] = [];
  for (const { specifier, line } of importSpecifiers(text)) {
    if (reachesModule(path, specifier, module)) {
      violations.push({ path, line, message });
    }
  }
  return violations;
}

function importsOutsideSystem(path: string, text: string, system: Module): Violation[] {
  const violations: Violation[] = [];
  for (const { specifier, line } of importSpecifiers(text)) {
    if (leavesModule(path, specifier, system)) {
      violations.push({ path, line, message: SYSTEM_MESSAGE });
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

// The other packages of the repository share the scope of the module's own name, @mythori/.
function leavesModule(fromPath: string, specifier: string, module: Module): boolean {
  if (reachesModule(fromPath, specifier, module)) {
    return false;
  }
  const isRelative = resolveSpecifier(fromPath, specifier) !== undefined;
  const scope = module.name.slice(0, module.name.indexOf('/') + 1);
  return isRelative || specifier.startsWith(scope);
}
