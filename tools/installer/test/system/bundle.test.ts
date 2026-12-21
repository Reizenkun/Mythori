import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { BUNDLE_LIMIT_MS, bundleBackend } from '../../src/system/bundle.ts';

// Longer than a bundle may take, so a hung one ends with its own reason.
const TEST_LIMIT_MS = BUNDLE_LIMIT_MS + 30_000;
const CLEANUP_LIMIT_MS = 30_000;
const ENTRY = 'main.ts';

const folders: string[] = [];

async function folderWith(files: Record<string, string>): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mythori-bundle-'));
  folders.push(folder);
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(folder, name), text);
  }
  return folder;
}

async function bundleIn(folder: string): Promise<string> {
  const bytes = await bundleBackend(join(folder, ENTRY), folder);
  return new TextDecoder().decode(bytes);
}

async function bundleOf(entryText: string): Promise<string> {
  return bundleIn(await folderWith({ [ENTRY]: entryText }));
}

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
}, CLEANUP_LIMIT_MS);

describe('bundleBackend', { timeout: TEST_LIMIT_MS }, () => {
  test('puts the entry and what it imports into one file, after the line that gives require', async () => {
    const folder = await folderWith({
      [ENTRY]: "import { side } from './side.ts';\nconsole.log('marker of the entry', side);\n",
      'side.ts': "export const side: string = 'marker of the side';\n",
    });
    const text = await bundleIn(folder);
    expect(text).toMatch(/^import \{ createRequire as __stageCreateRequire \} from 'node:module';/);
    expect(text).toContain('marker of the entry');
    expect(text).toContain('marker of the side');
  });

  test('gives the place of the migrations beside the bundle', async () => {
    const text = await bundleOf(
      [
        'declare const MYTHORI_MIGRATIONS_PLACE: string | undefined;',
        "const isBundled = typeof MYTHORI_MIGRATIONS_PLACE === 'string';",
        "console.log(isBundled ? MYTHORI_MIGRATIONS_PLACE : '../../../migrations');",
      ].join('\n'),
    );
    expect(text).toContain('"./migrations"');
    expect(text).not.toContain('MYTHORI_MIGRATIONS_PLACE');
  });

  test('holds no path of the machine it was made on', async () => {
    const folder = await folderWith({
      [ENTRY]: "import { side } from './side.ts';\nconsole.log(side);\n",
      'side.ts': 'export const side: number = 1;\n',
    });
    const text = await bundleIn(folder);
    // Without the drive: seen from another folder, a source is named by a path that climbs out
    // of it, such as ../../Users/<name>/.
    const place = folder.slice(parse(folder).root.length).replaceAll('\\', '/');
    expect(text.replaceAll(/\\+/g, '/')).not.toContain(place);
    // The sources are named all the same, as seen from the working folder.
    expect(text).toContain('// side.ts');
  });

  test("passes on esbuild's own reason for a source it cannot read", async () => {
    const bundling = bundleOf('const = 1;\n');
    await expect(bundling).rejects.toThrow('main.ts:1:6: ERROR:');
    await expect(bundling).rejects.not.toThrow('did not end within');
  });

  test('names an imported package that is not there', async () => {
    const bundling = bundleOf("import absent from 'absent-package';\nconsole.log(absent);\n");
    await expect(bundling).rejects.toThrow('Could not resolve "absent-package"');
  });

  test.each([
    ['require()', "require('absent-package')"],
    ['import()', "await import('absent-package')"],
  ])('refuses %s inside a try of a package that is not there', async (_name, call) => {
    const bundling = bundleOf(`try {\n  ${call};\n} catch {}\n`);
    await expect(bundling).rejects.toThrow('the bundle would look for absent-package when it runs');
  });

  test('allows a package the program does well without', async () => {
    await expect(bundleOf("try {\n  require('pg-native');\n} catch {}\n")).resolves.toContain(
      'pg-native',
    );
  });

  test("allows Node's own modules, with and without their prefix", async () => {
    const text = await bundleOf(
      "import { stat } from 'fs';\nimport { rm } from 'node:fs';\nconsole.log(stat, rm);\n",
    );
    expect(text).toContain('from "fs"');
    expect(text).toContain('from "node:fs"');
  });

  test('refuses a bundle that came with a warning, and says where', async () => {
    const bundling = bundleOf('export const isZero = (x: number) => x === -0;\n');
    await expect(bundling).rejects.toThrow(/main\.ts:1:\d+: Comparison with -0/);
  });
});
