import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PACKAGE_PROGRAMS } from '../src/tools/layout.ts';
import type { StageSources } from '../src/types/stage.ts';
import { peFile } from './pe-file.ts';

/** Writes the files, each by its path from the folder, and makes the folders they lie in. */
export async function writeFiles(
  folder: string,
  files: Record<string, string | Uint8Array>,
): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const path = join(folder, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
}

/** Makes under the folder a small set of all the stage is built from; a test then spoils one thing. */
export async function fakeSources(root: string): Promise<StageSources> {
  const node = peFile({ imports: ['KERNEL32.dll'] });
  const program = peFile({ linker: [14, 44], imports: ['KERNEL32.dll', 'VCRUNTIME140.dll'] });
  const postgresPrograms = Object.values(PACKAGE_PROGRAMS).map((path) => [path, program]);
  await writeFiles(root, {
    'work/main.ts': "console.log('the backend');\n",
    'migrations/0000_x.sql': 'select 1;\n',
    'migrations/meta/_journal.json': '{"entries":[]}\n',
    'licences/node.txt': 'the licence of Node\n',
    'licences/postgresql.txt': 'the licence of PostgreSQL\n',
    'node.exe': node,
  });
  await writeFiles(join(root, 'package'), {
    'package.json': '{"name":"postgres-programs"}\n',
    'LICENSE.md': 'the licence of the package\n',
    'README.md': 'not for the stage\n',
    'dist/index.js': 'export {};\n',
    'scripts/x.js': '// not for the stage\n',
    'native/share/a.txt': 'a\n',
    'native/lib/ext.dll': peFile({ linker: [14, 44], imports: ['MSVCP140.dll'] }),
    ...Object.fromEntries(postgresPrograms),
  });
  await writeFiles(join(root, 'vc'), {
    'vcruntime140.dll': peFile({ imports: ['KERNEL32.dll'] }),
    'vcruntime140_1.dll': peFile({ imports: ['VCRUNTIME140.dll'] }),
    'msvcp140.dll': peFile({ imports: ['VCRUNTIME140.dll', 'VCRUNTIME140_1.dll'] }),
    'concrt140.dll': peFile({ imports: ['MSVCP140.dll'] }),
  });
  return {
    repositoryRoot: join(root, 'work'),
    node: {
      program: join(root, 'node.exe'),
      version: 'v1.2.3',
      sha256: createHash('sha256').update(node).digest('hex'),
    },
    backendEntry: join(root, 'work/main.ts'),
    migrationsFolder: join(root, 'migrations'),
    postgresPackage: join(root, 'package'),
    licenceFolder: join(root, 'licences'),
    vcFolder: join(root, 'vc'),
  };
}
