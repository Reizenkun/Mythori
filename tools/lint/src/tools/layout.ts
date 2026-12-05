// The src/ folders that hold parts only.
export const PART_ROOTS: readonly string[] = [
  'packages/data/src',
  'packages/machine/src',
  'packages/system/src',
];

const INTERFACE_SOURCE = 'apps/web/src/';
const INTERFACE_FILE = /\.(?:[cm]?[jt]sx?|svelte|html)$/;
const SHARED_TEST_FOLDER = 'apps/web/src/lib/test/';
const ROUTES_FOLDER = 'apps/web/src/routes/';
const TEST_FOLDER = 'test';

// A path names its package in two folders, then src/.
const SOURCE_FOLDER = 'src';
const SOURCE_DEPTH = 2;

// The folders a page holds for itself; any other folder is a child page.
const PAGE_OWN_FOLDERS = ['components', 'tools', 'types', 'test'];

// The folders named after what their code is or touches.
const ROLE_FOLDERS = ['store', 'system', 'clients', 'tools', 'types', 'test', 'components'];

// True for a file of the interface's source that holds code: a script, a component or app.html.
export function isInterfaceSource(path: string): boolean {
  return path.startsWith(INTERFACE_SOURCE) && INTERFACE_FILE.test(path);
}

// True for a file in a test/ folder of the interface: src/lib/test, or a page's own test/.
// In a page, the first of its own folders on the way down decides: a page's test/ holds tests,
// a test/ inside its components/ or tools/ does not.
export function isInInterfaceTestFolder(path: string): boolean {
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

// In a package of parts the role is the folder right under the part; elsewhere it is the first
// folder below src/ named after a role. A file outside its package's src/ has none.
export function roleOf(path: string): string | undefined {
  const segments = path.split('/');
  if (segments[SOURCE_DEPTH] !== SOURCE_FOLDER) {
    return undefined;
  }
  const sourceFolder = segments.slice(0, SOURCE_DEPTH + 1).join('/');
  const folders = segments.slice(SOURCE_DEPTH + 1, -1);
  if (PART_ROOTS.includes(sourceFolder)) {
    // The first folder is the part, the second its role.
    return folders[1];
  }
  return folders.find((folder) => ROLE_FOLDERS.includes(folder));
}

// A folder named test anywhere above the file.
export function isInTestFolder(path: string): boolean {
  return path.split('/').slice(0, -1).includes(TEST_FOLDER);
}
