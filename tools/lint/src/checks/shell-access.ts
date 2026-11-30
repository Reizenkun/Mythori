import { importSpecifiers } from '../imports.ts';
import type { Repository, Violation } from '../types/repository.ts';

const INTERFACE_SOURCE = 'apps/web/src/';
const SHELL_FOLDER = 'apps/web/src/lib/tools/shell/';
const INTERFACE_FILE = /\.(?:[cm]?[jt]sx?|svelte|html)$/;
const SHELL_PACKAGE_PREFIX = '@tauri-apps/';

// A test stands in for the shell with its mocks, so that one package is open to the files of a
// test/ folder of the interface, a page's own or src/lib/test: the tests and their helpers. A
// test/ folder elsewhere holds code that production may import.
const TEST_MOCKS_PACKAGE = '@tauri-apps/api/mocks';
const SHARED_TEST_FOLDER = 'apps/web/src/lib/test/';
const ROUTES_FOLDER = 'apps/web/src/routes/';
const TEST_FOLDER = 'test';

// The folders a page holds for itself; any other folder is a child page.
const PAGE_OWN_FOLDERS = ['components', 'tools', 'types', 'test'];

const INVOKE_CALL = /\binvoke\s*(?:<[^()]*>)?\s*\(/;
const SHELL_GLOBAL = /\b__TAURI[A-Z_]*__\b/;

const IMPORT_MESSAGE =
  'Only src/lib/tools/shell imports a @tauri-apps package; a test may import @tauri-apps/api/mocks.';
const CALL_MESSAGE =
  'Only src/lib/tools/shell calls invoke: other files reach the shell through it.';
const GLOBAL_MESSAGE =
  "Only src/lib/tools/shell reads the shell's globals such as window.__TAURI__.";

export function checkShellAccess(repository: Repository): Violation[] {
  const violations: Violation[] = [];
  for (const path of repository.paths) {
    if (!isChecked(path)) {
      continue;
    }
    const text = repository.read(path);
    violations.push(...shellImports(path, text));
    violations.push(...shellCallsAndGlobals(path, text));
  }
  return violations;
}

function isChecked(path: string): boolean {
  const isInterfaceFile = path.startsWith(INTERFACE_SOURCE) && INTERFACE_FILE.test(path);
  const isShellFile = path.startsWith(SHELL_FOLDER);
  return isInterfaceFile && !isShellFile;
}

// In a page, the first of its own folders on the way down decides: a page's test/ holds tests,
// a test/ inside its components/ or tools/ does not.
function isInTestFolder(path: string): boolean {
  if (path.startsWith(SHARED_TEST_FOLDER)) {
    return true;
  }
  if (!path.startsWith(ROUTES_FOLDER)) {
    return false;
  }
  const folders = path.slice(ROUTES_FOLDER.length).split('/').slice(0, -1);
  const pageOwnFolder = folders.find((folder) => PAGE_OWN_FOLDERS.includes(folder));
  return pageOwnFolder === TEST_FOLDER;
}

function shellImports(path: string, text: string): Violation[] {
  const canImportMocks = isInTestFolder(path);
  const violations: Violation[] = [];
  for (const { specifier, line } of importSpecifiers(text)) {
    const isShellPackage = specifier.startsWith(SHELL_PACKAGE_PREFIX);
    const isTestMock = canImportMocks && specifier === TEST_MOCKS_PACKAGE;
    if (isShellPackage && !isTestMock) {
      violations.push({ path, line, message: IMPORT_MESSAGE });
    }
  }
  return violations;
}

// Comments are not skipped on purpose: a call or a global that a comment names is reported too.
function shellCallsAndGlobals(path: string, text: string): Violation[] {
  const violations: Violation[] = [];
  for (const [index, content] of text.split('\n').entries()) {
    const line = index + 1;
    if (INVOKE_CALL.test(content)) {
      violations.push({ path, line, message: CALL_MESSAGE });
    }
    if (SHELL_GLOBAL.test(content)) {
      violations.push({ path, line, message: GLOBAL_MESSAGE });
    }
  }
  return violations;
}
