import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, test } from 'vitest';
import { BUNDLE_LIMIT_MS, bundleBackend } from '../../src/system/bundle.ts';

const runFile = promisify(execFile);

// A small program ends in under a second; the rest is for a loaded machine.
const RUN_LIMIT_MS = 30_000;
// Longer than a bundle and its run may take, so a hung one ends with its own reason.
const TEST_LIMIT_MS = BUNDLE_LIMIT_MS + RUN_LIMIT_MS + 30_000;
const CLEANUP_LIMIT_MS = 30_000;
const ENTRY = 'main.ts';

const folders: string[] = [];

async function folderWith(files: Record<string, string>): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mythori-bundle-'));
  folders.push(folder);
  for (const [name, text] of Object.entries(files)) {
    const path = join(folder, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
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

function isEndedByLimit(error: unknown): boolean {
  // An output over the buffer's size sets `killed` too, with a code.
  const { killed, code } = error as { killed?: unknown; code?: unknown };
  return killed === true && code === null;
}

/** Runs the file under this Node, with nothing of the machine that changes where Node looks. */
async function runBundle(
  file: string,
  args: readonly string[] = [],
  env: Readonly<Record<string, string>> = {},
): Promise<{ stdout: string; stderr: string }> {
  const ownEnv = Object.entries(process.env).filter(
    ([name]) => !/^NODE_(?:OPTIONS|PATH)$/i.test(name),
  );
  try {
    return await runFile(process.execPath, [file, ...args], {
      env: { ...Object.fromEntries(ownEnv), ...env },
      timeout: RUN_LIMIT_MS,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
  } catch (error) {
    if (isEndedByLimit(error)) {
      const reason = `the bundle did not end within ${RUN_LIMIT_MS} ms and was ended`;
      throw new Error(reason, { cause: error });
    }
    throw error;
  }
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

  test("runs under Node, and its require() finds Node's own modules", async () => {
    const folder = await folderWith({ [ENTRY]: "console.log(typeof require('node:os').cpus);\n" });
    const bytes = await bundleBackend(join(folder, ENTRY), folder);
    const file = join(await folderWith({}), 'backend.mjs');
    await writeFile(file, bytes);
    const { stdout } = await runBundle(file);
    expect(stdout.trim()).toBe('function');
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
