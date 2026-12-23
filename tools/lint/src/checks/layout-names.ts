import { posix } from 'node:path';
import { PART_ROOTS } from '../tools/layout.ts';
import type { Repository, Violation } from '../types/repository.ts';

interface Folder {
  path: string;
  files: string[];
  folders: Map<string, Folder>;
}

interface Shape {
  files: readonly string[];
  folders: readonly string[];
  message: string;
}

interface PackageTop {
  folder: string;
  files: readonly string[];
}

// The top of a src/ holds folders and the files that start a program or assemble the package.
// Its folders are not judged here.
const PACKAGE_TOPS: readonly PackageTop[] = [
  { folder: 'apps/backend/src', files: ['main.ts', 'app.ts'] },
  { folder: 'tools/lint/src', files: ['repository.ts'] },
  { folder: 'tools/installer/src', files: ['build.ts'] },
  { folder: 'tools/project-import/src', files: ['run.ts'] },
  { folder: 'apps/shell/src', files: ['main.rs', 'lib.rs'] },
  { folder: 'packages/shared/src', files: [] },
  ...PART_ROOTS.map((folder) => ({ folder, files: [] })),
];

const SHARED_FOLDER = 'apps/web/src/lib';
const ROOT_PAGE = 'apps/web/src/routes';

// What a page or src/lib holds for itself, as opposed to its child pages.
const INTERFACE_FOLDERS = ['components', 'tools', 'types', 'test'];

const PART_SHAPE: Shape = {
  files: ['index.ts', 'routes.ts'],
  folders: ['store', 'system', 'clients', 'tools', 'types', 'test'],
  message:
    "A part's folder holds only index.ts, routes.ts, store/, system/, clients/, tools/, types/ and test/.",
};

const SHARED_SHAPE: Shape = {
  files: [],
  folders: INTERFACE_FOLDERS,
  message: 'src/lib holds only components/, tools/, types/ and test/.',
};

const PAGE_FILE_MESSAGE =
  "A page's folder holds only +page, +layout and +error files, components/, tools/, types/, test/ and child pages.";

const CHILD_PAGE_MESSAGE =
  'A folder inside a page is components/, tools/, types/, test/ or a child page with a +page, +layout or +error file.';

// Any file SvelteKit serves begins with it: +page, +layout, +error, +server.
const SVELTEKIT_FILE_PREFIX = '+';

// SvelteKit's default extensions of a route file: apps/web sets no others.
const SVELTEKIT_EXTENSIONS = ['.svelte', '.js', '.ts'];
const COMPONENT_EXTENSION = '.svelte';

// SvelteKit skips a + file whose name holds one of these, so a page's test may be +page.test.ts.
const SKIPPED_BY_SVELTEKIT = ['.test.', '.spec.', '.stories.'];

const DECLARATION_SUFFIX = '.d.ts';

// SvelteKit's own names of a route file, which it skips as a declaration such as +page.d.ts.
// In a .svelte file the '@' names the layout a page or a layout resets to, such as
// +page@(group).svelte.
const COMPONENT_NAME = /^\+(?:page(?:@.*)?|layout(?:@.*)?|error)$/;
// The '@' here only lets a declaration such as +page@x.d.ts be skipped: SvelteKit stops the
// build on a module that names a layout.
const MODULE_NAME =
  /^\+(?:server|page(?:@[a-zA-Z0-9_-]*)?(?:\.server)?|layout(?:@[a-zA-Z0-9_-]*)?(?:\.server)?)$/;

// SvelteKit serves it as an endpoint, not as a page, so it is no page's route file.
const ENDPOINT_NAME = '+server';

// Only a .svelte route file may name a layout.
const NAMED_LAYOUT_MARK = '@';

const ROUTE_FILE_PLACE_MESSAGE =
  'A route file does not lie inside components/, tools/, types/ or test/: SvelteKit would serve that folder as a page.';

export function checkLayoutNames(repository: Repository): Violation[] {
  const root = treeOf(repository.paths);
  return [
    ...checkPackageTops(root),
    ...checkParts(root),
    ...checkSharedFolder(root),
    ...checkPages(root),
    ...checkRouteFilePlaces(repository.paths),
  ];
}

// The page check does not descend into a page's own folders, so a route file there is looked
// for on its own, at any depth.
function checkRouteFilePlaces(paths: readonly string[]): Violation[] {
  const violations: Violation[] = [];
  for (const path of paths) {
    const isUnderRoutes = path.startsWith(`${ROOT_PAGE}/`);
    if (!isUnderRoutes || !isReadAsRouteFile(posix.basename(path))) {
      continue;
    }
    const folderBelowRoutes = posix.dirname(path).slice(ROOT_PAGE.length + 1);
    const folders = folderBelowRoutes.split('/');
    const isInsidePageFolder = folders.some((folder) => INTERFACE_FOLDERS.includes(folder));
    if (isInsidePageFolder) {
      violations.push({ path, message: ROUTE_FILE_PLACE_MESSAGE });
    }
  }
  return violations;
}

// The file is read as SvelteKit reads routes/: what it does not skip, it serves as a route or
// stops the build on as a reserved name.
function isReadAsRouteFile(name: string): boolean {
  const hasRouteExtension = SVELTEKIT_EXTENSIONS.some((extension) => name.endsWith(extension));
  if (!name.startsWith(SVELTEKIT_FILE_PREFIX) || !hasRouteExtension) {
    return false;
  }
  const isSkipped = SKIPPED_BY_SVELTEKIT.some((mark) => name.includes(mark));
  if (isSkipped) {
    return false;
  }
  return !isRouteDeclaration(name);
}

function isRouteDeclaration(name: string): boolean {
  if (!name.endsWith(DECLARATION_SUFFIX)) {
    return false;
  }
  const routeName = withoutExtension(name.slice(0, -DECLARATION_SUFFIX.length));
  return COMPONENT_NAME.test(routeName) || MODULE_NAME.test(routeName);
}

// True for a file SvelteKit serves as a page, a layout or an error page.
function isPageRouteFile(name: string): boolean {
  if (!isReadAsRouteFile(name)) {
    return false;
  }
  const routeName = withoutExtension(name);
  if (name.endsWith(COMPONENT_EXTENSION)) {
    return COMPONENT_NAME.test(routeName);
  }
  const isEndpoint = routeName === ENDPOINT_NAME;
  const hasNamedLayout = routeName.includes(NAMED_LAYOUT_MARK);
  if (isEndpoint || hasNamedLayout) {
    return false;
  }
  return MODULE_NAME.test(routeName);
}

function withoutExtension(name: string): string {
  const extension = SVELTEKIT_EXTENSIONS.find((candidate) => name.endsWith(candidate));
  if (extension === undefined) {
    return name;
  }
  return name.slice(0, -extension.length);
}

// Every file counts, a dot file too.
function checkPackageTops(root: Folder): Violation[] {
  const violations: Violation[] = [];
  for (const top of PACKAGE_TOPS) {
    const names = folderAt(root, top.folder)?.files ?? [];
    const message = packageTopMessage(top);
    for (const name of names) {
      if (!top.files.includes(name)) {
        violations.push({ path: posix.join(top.folder, name), message });
      }
    }
  }
  return violations;
}

function packageTopMessage(top: PackageTop): string {
  const allowed = top.files.length === 0 ? 'folders' : `folders and ${top.files.join(', ')}`;
  return `${top.folder} holds at its top only ${allowed}: any other file goes into a folder named after its role.`;
}

function checkParts(root: Folder): Violation[] {
  const violations: Violation[] = [];
  for (const partRoot of PART_ROOTS) {
    const parts = folderAt(root, partRoot)?.folders.values() ?? [];
    for (const part of parts) {
      violations.push(...entriesOutside(part, PART_SHAPE));
    }
  }
  return violations;
}

function checkSharedFolder(root: Folder): Violation[] {
  const shared = folderAt(root, SHARED_FOLDER);
  if (shared === undefined) {
    return [];
  }
  return entriesOutside(shared, SHARED_SHAPE);
}

function checkPages(root: Folder): Violation[] {
  const rootPage = folderAt(root, ROOT_PAGE);
  if (rootPage === undefined) {
    return [];
  }
  return checkPage(rootPage);
}

function checkPage(page: Folder): Violation[] {
  const violations: Violation[] = [];
  for (const name of page.files) {
    if (!isPageRouteFile(name)) {
      violations.push({ path: posix.join(page.path, name), message: PAGE_FILE_MESSAGE });
    }
  }
  for (const [name, folder] of page.folders) {
    if (INTERFACE_FOLDERS.includes(name)) {
      continue;
    }
    if (!holdsRouteFile(folder)) {
      violations.push({ path: folder.path, message: CHILD_PAGE_MESSAGE });
      continue;
    }
    violations.push(...checkPage(folder));
  }
  return violations;
}

// A route file inside components/ or another folder of the page's own does not make a page.
function holdsRouteFile(folder: Folder): boolean {
  const hasOwnRouteFile = folder.files.some(isPageRouteFile);
  if (hasOwnRouteFile) {
    return true;
  }
  for (const [name, child] of folder.folders) {
    const isChildPage = !INTERFACE_FOLDERS.includes(name);
    if (isChildPage && holdsRouteFile(child)) {
      return true;
    }
  }
  return false;
}

function entriesOutside(folder: Folder, shape: Shape): Violation[] {
  const violations: Violation[] = [];
  for (const name of folder.files) {
    if (!shape.files.includes(name)) {
      violations.push({ path: posix.join(folder.path, name), message: shape.message });
    }
  }
  for (const [name, child] of folder.folders) {
    if (!shape.folders.includes(name)) {
      violations.push({ path: child.path, message: shape.message });
    }
  }
  return violations;
}

function treeOf(paths: readonly string[]): Folder {
  const root: Folder = { path: '', files: [], folders: new Map() };
  for (const path of paths) {
    let folder = root;
    for (const name of posix.dirname(path).split('/')) {
      folder = childOf(folder, name);
    }
    folder.files.push(posix.basename(path));
  }
  return root;
}

function childOf(folder: Folder, name: string): Folder {
  const existing = folder.folders.get(name);
  if (existing !== undefined) {
    return existing;
  }
  const child: Folder = { path: posix.join(folder.path, name), files: [], folders: new Map() };
  folder.folders.set(name, child);
  return child;
}

function folderAt(root: Folder, path: string): Folder | undefined {
  let folder = root;
  for (const name of path.split('/')) {
    const child = folder.folders.get(name);
    if (child === undefined) {
      return undefined;
    }
    folder = child;
  }
  return folder;
}
