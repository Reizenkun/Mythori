import { posix } from 'node:path';
import { importSpecifiers, resolveSpecifier } from '../tools/imports.ts';
import type { Repository, Violation } from '../types/repository.ts';

const ROUTES_FOLDER = 'apps/web/src/routes/';
const INTERFACE_SOURCE = 'apps/web/src';
const LIB_FOLDER = 'apps/web/src/lib';

// SvelteKit's alias of src/lib, and Vite's path from the interface's root.
const LIB_ALIAS = '$lib';
const SOURCE_ROOT = '/src/';
const PAGE_SCRIPT = /\.(?:[cm]?[jt]sx?|svelte)$/;

// The folders a page holds for itself; any other folder is a child page.
const INTERFACE_FOLDERS = ['components', 'tools', 'types', 'test'];

const MESSAGE =
  "A page does not import another page's files: what two pages need lives in src/lib.";

export function checkPageImports(repository: Repository): Violation[] {
  const violations: Violation[] = [];
  for (const path of repository.paths) {
    const isPageScript = path.startsWith(ROUTES_FOLDER) && PAGE_SCRIPT.test(path);
    if (isPageScript) {
      violations.push(...importsOfOtherPages(path, repository.read(path)));
    }
  }
  return violations;
}

function importsOfOtherPages(path: string, text: string): Violation[] {
  const page = pageOf(path);
  const violations: Violation[] = [];
  for (const { specifier, line } of importSpecifiers(text)) {
    const target = interfacePathOf(path, specifier);
    if (target === undefined) {
      continue;
    }
    const isInRoutes = target.startsWith(ROUTES_FOLDER);
    if (!isInRoutes) {
      continue;
    }
    if (pageOf(target) !== page) {
      violations.push({ path, line, message: MESSAGE });
    }
  }
  return violations;
}

// '$lib/..' and '/src/' reach a page's files as surely as a relative path does.
function interfacePathOf(fromPath: string, specifier: string): string | undefined {
  const isLibPath = specifier === LIB_ALIAS || specifier.startsWith(`${LIB_ALIAS}/`);
  if (isLibPath) {
    return posix.join(LIB_FOLDER, specifier.slice(LIB_ALIAS.length));
  }
  if (specifier.startsWith(SOURCE_ROOT)) {
    return posix.join(INTERFACE_SOURCE, specifier.slice(SOURCE_ROOT.length));
  }
  return resolveSpecifier(fromPath, specifier);
}

// A parent page and its child are different pages, so the page is cut only at a folder the
// page holds for itself: routes/work/tools/counters.svelte.ts belongs to routes/work.
function pageOf(path: string): string {
  const folders = path.slice(ROUTES_FOLDER.length).split('/').slice(0, -1);
  const pageFolders: string[] = [];
  for (const folder of folders) {
    if (isPageOwnFolder(folder)) {
      break;
    }
    pageFolders.push(folder);
  }
  return pageFolders.join('/');
}

// A glob's brace list, such as {components,tools}, stays in the page when every name in it does.
function isPageOwnFolder(folder: string): boolean {
  const isBraceList = folder.startsWith('{') && folder.endsWith('}');
  const names = isBraceList ? folder.slice(1, -1).split(',') : [folder];
  return names.every((name) => INTERFACE_FOLDERS.includes(name));
}
