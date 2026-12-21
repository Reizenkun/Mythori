import { findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { reasonText } from '@mythori/system/processes/index.ts';
import type { StageSources } from '../types/stage.ts';
import { pinnedNode } from './node-program.ts';
import { vcRuntimeFolder } from './vc-runtime.ts';

const POSTGRES_PACKAGE = '@embedded-postgres/windows-x64';

/** The folder of the PostgreSQL package, as the database's code would find it. */
function postgresPackageFolder(repositoryRoot: string): string {
  const owner = pathToFileURL(join(repositoryRoot, 'packages/data/package.json'));
  let manifest: string | undefined;
  try {
    // Not require.resolve: the package does not export its package.json.
    manifest = findPackageJSON(POSTGRES_PACKAGE, owner);
  } catch (error) {
    throw new Error(`${POSTGRES_PACKAGE} is not installed: ${reasonText(error)}`, { cause: error });
  }
  if (manifest === undefined) {
    throw new Error(`${POSTGRES_PACKAGE} is not installed`);
  }
  return dirname(manifest);
}

/** Everything the stage is built from, found on this machine; an error says what is not there. */
export async function stageSources(repositoryRoot: string): Promise<StageSources> {
  const { platform, arch } = process;
  if (platform !== 'win32' || arch !== 'x64') {
    throw new Error(`the stage is built on Windows x64 alone, and this is ${platform} ${arch}`);
  }
  const node = await pinnedNode(process.execPath, process.version);
  const postgresPackage = postgresPackageFolder(repositoryRoot);
  const { folder: vcFolder } = await vcRuntimeFolder();
  return {
    repositoryRoot,
    node,
    backendEntry: join(repositoryRoot, 'apps/backend/src/main.ts'),
    migrationsFolder: join(repositoryRoot, 'packages/data/migrations'),
    postgresPackage,
    licenceFolder: join(repositoryRoot, 'tools/installer/licenses'),
    vcFolder,
  };
}
