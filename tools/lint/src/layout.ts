const SHARED_TEST_FOLDER = 'apps/web/src/lib/test/';
const ROUTES_FOLDER = 'apps/web/src/routes/';
const TEST_FOLDER = 'test';

// The folders a page holds for itself; any other folder is a child page.
const PAGE_OWN_FOLDERS = ['components', 'tools', 'types', 'test'];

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
