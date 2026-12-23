import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { pathToFileURL } from 'node:url';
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

// The program's folder of the run below, in a folder with letters, spaces and signs a URL escapes.
const PROGRAM_PARENT = 'жзи 가나다 กขค #1 100%';
const PROGRAM = `${PROGRAM_PARENT}/backend`;

// Each writes a file beside itself when its code runs.
const PLANTED_COMMON = `require('node:fs').writeFileSync(require('node:path').join(__dirname, 'ran.txt'), '');
module.exports = 'planted';
`;
const PLANTED_ESM = `import { writeFileSync } from 'node:fs';
writeFileSync(new URL('./ran.txt', import.meta.url), '');
export default 'planted';
`;
const PLANTED = {
  'pg-native': 'node_modules/pg-native',
  'planted-esm': 'node_modules/planted-esm',
  'by-node-path': 'elsewhere/node_modules/by-node-path',
  'by-home': 'home/.node_modules/by-home',
} as const;

// All names but the first come as arguments, so esbuild sees none of them.
const LOOKUPS_ENTRY = `import { createRequire } from 'node:module';
import * as os from 'node:os';

const urls = JSON.parse(process.argv[2]);
const names = JSON.parse(process.argv[3]);
const ownRequire = createRequire(import.meta.url);
const imported = async (name) => (await import(name)).default;

const lookups = {
  'literal require': () => require('pg-native'),
  'require of its own making': () => ownRequire(names.common),
  'require.resolve': () => ownRequire.resolve(names.common),
  'import()': () => imported(names.esm),
  'import.meta.resolve': () => import.meta.resolve(names.esm),
  'by NODE_PATH': () => ownRequire(names.byNodePath),
  'by the home folder': () => ownRequire(names.byHome),
  'own package': () => imported(names.ownPackage),
  'own CommonJS package': () => ownRequire(names.ownCommon),
  'file beside': () => imported(names.beside),
  'file outside': () => imported(urls.outside),
  'file in a folder that begins alike': () => imported(urls.near),
  absent: () => ownRequire(names.absent),
  "Node's own": () => [typeof require('node:os').cpus, typeof os.cpus],
};
const answers = {};
for (const [label, look] of Object.entries(lookups)) {
  try {
    answers[label] = 'found ' + (await look());
  } catch (error) {
    answers[label] = 'refused ' + error.code;
  }
}
console.log(JSON.stringify(answers));
`;
const LOOKUP_NAMES = {
  common: 'pg-native',
  esm: 'planted-esm',
  byNodePath: 'by-node-path',
  byHome: 'by-home',
  ownPackage: 'own-package',
  ownCommon: '@own/common',
  beside: './beside.mjs',
  absent: 'absent-package',
};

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

function packageFiles(
  folder: string,
  type: 'commonjs' | 'module',
  code: string,
): Record<string, string> {
  return {
    [`${folder}/package.json`]: JSON.stringify({ type, main: './index.js' }),
    [`${folder}/index.js`]: code,
  };
}

/** The entry of the lookups, and around the place of its program all that it must not load. */
async function plantedFolder(): Promise<string> {
  const folder = await folderWith({
    ...packageFiles(PLANTED['pg-native'], 'commonjs', PLANTED_COMMON),
    ...packageFiles(PLANTED['planted-esm'], 'module', PLANTED_ESM),
    ...packageFiles(PLANTED['by-node-path'], 'commonjs', PLANTED_COMMON),
    ...packageFiles(PLANTED['by-home'], 'commonjs', PLANTED_COMMON),
    'outside.mjs': "export default 'outside';\n",
    [`src/${ENTRY}`]: LOOKUPS_ENTRY,
    [`${PROGRAM_PARENT}/backend-other/near.mjs`]: "export default 'near';\n",
    [`${PROGRAM}/beside.mjs`]: "export default 'beside';\n",
    ...packageFiles(`${PROGRAM}/node_modules/own-package`, 'module', "export default 'own';\n"),
    ...packageFiles(`${PROGRAM}/node_modules/@own/common`, 'commonjs', "module.exports = 'own';\n"),
  });
  // Node names a file by its real path, and the temp folder's may be written another way.
  return realpath(folder);
}

/** The planted packages whose code has run. */
async function ranPackages(folder: string): Promise<string[]> {
  const ran: string[] = [];
  for (const [name, place] of Object.entries(PLANTED)) {
    const files = await readdir(join(folder, place));
    if (files.includes('ran.txt')) {
      ran.push(name);
    }
  }
  return ran;
}

function guardLine(specifier: string, path: string): string {
  return `not loaded, it lies outside the program: ${specifier} at ${pathToFileURL(path).href}`;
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

  test('loads nothing from outside its own folder, and everything inside it', async () => {
    const root = await plantedFolder();
    const file = join(root, PROGRAM, 'backend.mjs');
    await writeFile(file, await bundleBackend(join(root, 'src', ENTRY), join(root, 'src')));
    const outside = join(root, 'outside.mjs');
    const near = join(root, PROGRAM_PARENT, 'backend-other/near.mjs');
    const urls = { outside: pathToFileURL(outside).href, near: pathToFileURL(near).href };
    const home = join(root, 'home');

    const { stdout, stderr } = await runBundle(
      file,
      [JSON.stringify(urls), JSON.stringify(LOOKUP_NAMES)],
      { NODE_PATH: join(root, 'elsewhere/node_modules'), USERPROFILE: home, HOME: home },
    );

    // Soft, so a failed run shows what was found, what ran and what was said.
    expect.soft(JSON.parse(stdout)).toEqual({
      'literal require': 'refused MODULE_NOT_FOUND',
      'require of its own making': 'refused MODULE_NOT_FOUND',
      'require.resolve': 'refused MODULE_NOT_FOUND',
      'import()': 'refused ERR_MODULE_NOT_FOUND',
      'import.meta.resolve': 'refused ERR_MODULE_NOT_FOUND',
      'by NODE_PATH': 'refused MODULE_NOT_FOUND',
      'by the home folder': 'refused MODULE_NOT_FOUND',
      'own package': 'found own',
      'own CommonJS package': 'found own',
      'file beside': 'found beside',
      'file outside': 'refused ERR_MODULE_NOT_FOUND',
      'file in a folder that begins alike': 'refused ERR_MODULE_NOT_FOUND',
      absent: 'refused MODULE_NOT_FOUND',
      "Node's own": 'found function,function',
    });
    expect.soft(await ranPackages(root)).toEqual([]);
    // One line for each lookup that was refused, and none for the package that is nowhere.
    const nativeLine = guardLine('pg-native', join(root, PLANTED['pg-native'], 'index.js'));
    const esmLine = guardLine('planted-esm', join(root, PLANTED['planted-esm'], 'index.js'));
    const said = stderr.split('\n').filter((line) => line !== '');
    expect
      .soft(said.sort())
      .toEqual(
        [
          nativeLine,
          nativeLine,
          nativeLine,
          esmLine,
          esmLine,
          guardLine('by-node-path', join(root, PLANTED['by-node-path'], 'index.js')),
          guardLine('by-home', join(root, PLANTED['by-home'], 'index.js')),
          guardLine(urls.outside, outside),
          guardLine(urls.near, near),
        ].sort(),
      );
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

  test('refuses a package imported before the first line of the bundle runs', async () => {
    const bundling = bundleOf("import '@embedded-postgres/windows-x64';\n");
    await expect(bundling).rejects.toThrow(
      'it imports @embedded-postgres/windows-x64 before its first line runs',
    );
  });

  test.each([
    ['an import', "import { Worker } from 'node:worker_threads';\nconsole.log(Worker);\n"],
    ['a require() without the prefix', "console.log(require('worker_threads'));\n"],
    ['an import()', "console.log(await import('node:worker_threads'));\n"],
  ])('refuses a bundle that could start a thread, by %s', async (_name, entry) => {
    await expect(bundleOf(entry)).rejects.toThrow('would not carry the guard');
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
