import { importSpecifiers, resolveSpecifier } from '../imports.ts';
import type { Repository, Violation } from '../types/repository.ts';

const ROUTES_FOLDER = 'apps/web/src/routes/';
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
    const target = resolveSpecifier(path, specifier);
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

// A parent page and its child are different pages, so the page is cut only at a folder the
// page holds for itself: routes/work/tools/counters.svelte.ts belongs to routes/work.
function pageOf(path: string): string {
  const folders = path.slice(ROUTES_FOLDER.length).split('/').slice(0, -1);
  const pageFolders: string[] = [];
  for (const folder of folders) {
    if (INTERFACE_FOLDERS.includes(folder)) {
      break;
    }
    pageFolders.push(folder);
  }
  return pageFolders.join('/');
}
