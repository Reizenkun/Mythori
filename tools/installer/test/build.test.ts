import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildFindings, buildSetupFile } from '../src/build.ts';
import { listTree } from '../src/system/stage-folder.ts';
import { bundlerVersion } from '../src/system/tauri-build.ts';
import type { BuildEvidence } from '../src/types/installer.ts';
import type { StageReport, TreeEntry } from '../src/types/stage.ts';
import { writeFiles } from './fake-sources.ts';
import { filledTemplate } from './filled-template.ts';
import { peFile } from './pe-file.ts';

// The command refuses at once, but on a busy machine a start of Node takes tens of seconds.
const RUN_LIMIT_MS = 60_000;
const COMMAND_TEST_LIMIT_MS = RUN_LIMIT_MS + 30_000;
// A few small files written, listed and removed.
const FILES_LIMIT_MS = 60_000;

const COMMAND = fileURLToPath(new URL('../src/build.ts', import.meta.url));
const TEMPLATE_PATH = 'apps/shell/installer/installer.nsi';
const TEMPLATE = await readFile(new URL(`../../../${TEMPLATE_PATH}`, import.meta.url), 'utf8');
const SHELL = 'C:\\work\\apps\\shell';
const STAGE_FOLDER = `${SHELL}\\target\\stage`;
const SCRIPT_FOLDER = `${SHELL}\\target\\release\\nsis\\x64`;
const PROGRAM_FILE = `${SHELL}\\target\\release\\mythori-shell.exe`;
const PATHS = ['runtime/node.exe', 'runtime/backend/backend.mjs', 'licenses/node.txt'];
const SCRIPT_LINES = filledTemplate(TEMPLATE, {
  stageFolder: STAGE_FOLDER,
  scriptFolder: SCRIPT_FOLDER,
  programFile: PROGRAM_FILE,
  paths: PATHS,
});
const STAGE: StageReport = {
  node: { version: 'v24.0.0', sha256: '' },
  vcLibraries: { folder: '', names: [] },
  files: PATHS.map((path) => ({ path, bytes: 1 })),
  totalBytes: PATHS.length,
};

// Everything runs as it does; one test names another release of the bundler.
vi.mock('../src/system/tauri-build.ts', { spy: true });

let folders: string[] = [];

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mythori-installer-build-'));
  folders.push(folder);
  return folder;
}

async function removeFolders(): Promise<void> {
  const made = folders;
  folders = [];
  for (const folder of made) {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/** A setup file whose manifest asks for the level. */
function setupFileOf(level: string): Uint8Array {
  const manifest = `<assembly><requestedExecutionLevel level="${level}" uiAccess="false"/></assembly>`;
  return peFile({ bits: 32, manifest });
}

/** The listing of a real folder that holds these files. */
async function listingOf(...paths: string[]): Promise<TreeEntry[]> {
  const folder = await temporaryFolder();
  await writeFiles(folder, Object.fromEntries(paths.map((path) => [path, path])));
  return await listTree(folder);
}

/** The listing with one entry a byte longer. */
function grown(listing: readonly TreeEntry[], path: string): TreeEntry[] {
  expect(listing.map((entry) => entry.path)).toContain(path);
  return listing.map((entry) =>
    entry.path === path ? { ...entry, bytes: entry.bytes + 1 } : entry,
  );
}

describe('buildFindings', { timeout: FILES_LIMIT_MS }, () => {
  let clean: BuildEvidence;
  let listing: TreeEntry[];

  beforeAll(async () => {
    listing = await listingOf(...PATHS);
    clean = {
      script: {
        scriptText: SCRIPT_LINES.join('\n'),
        scriptFolder: SCRIPT_FOLDER,
        templateText: TEMPLATE,
        stage: STAGE,
        stageFolder: STAGE_FOLDER,
        programFile: PROGRAM_FILE,
      },
      setupFile: setupFileOf('asInvoker'),
      program: peFile({ imports: ['kernel32.dll'] }),
      stageBefore: listing,
      stageAfter: listing,
      profileBefore: null,
      profileAfter: null,
      localTools: await listingOf('NSIS/makensis.exe'),
    };
  }, FILES_LIMIT_MS);

  afterAll(removeFolders, FILES_LIMIT_MS);

  function whatIsFound(change: Partial<BuildEvidence>): string[] {
    return buildFindings({ ...clean, ...change }).map((finding) => finding.what);
  }

  test('finds nothing wrong with a clean build', () => {
    expect(buildFindings(clean)).toEqual([]);
  });

  test('checks the script', () => {
    const isNodeLine = (line: string): boolean => line.includes('"/oname=runtime\\node.exe"');
    expect(SCRIPT_LINES.filter(isNodeLine)).toHaveLength(1);
    const scriptText = SCRIPT_LINES.filter((line) => !isNodeLine(line)).join('\n');
    expect(whatIsFound({ script: { ...clean.script, scriptText } })).toContain('not_installed');
  });

  test('reads from the setup file which rights it asks for', () => {
    expect(whatIsFound({ setupFile: setupFileOf('requireAdministrator') })).toEqual(['level']);
    expect(whatIsFound({ setupFile: peFile({ bits: 32 }) })).toEqual(['no_manifest']);
  });

  test('names each Visual C++ library the program needs', () => {
    const program = peFile({ imports: ['VCRUNTIME140.dll', 'kernel32.dll', 'MSVCP140.dll'] });
    expect(buildFindings({ ...clean, program })).toEqual([
      { what: 'shell_library', detail: 'vcruntime140.dll' },
      { what: 'shell_library', detail: 'msvcp140.dll' },
    ]);
  });

  test('refuses a program that names no library: its imports were not read', () => {
    expect(() => buildFindings({ ...clean, program: peFile() })).toThrow('names no library');
  });

  test('names the staged file that changed while the bundler ran', () => {
    const stageAfter = grown(listing, 'runtime/node.exe');
    expect(buildFindings({ ...clean, stageAfter })).toEqual([
      { what: 'stage_changed', detail: 'runtime/node.exe' },
    ]);
  });

  test("sees the bundler's folder in the profile come and go, an empty one too", () => {
    expect(whatIsFound({ profileBefore: null, profileAfter: [] })).toEqual(['profile_written']);
    expect(whatIsFound({ profileBefore: [], profileAfter: null })).toEqual(['profile_written']);
    expect(whatIsFound({ profileBefore: listing, profileAfter: null })).toEqual([
      'profile_written',
    ]);
  });

  test('names what changed in the folder of the profile', () => {
    const profileAfter = grown(listing, 'licenses/node.txt');
    const findings = buildFindings({ ...clean, profileBefore: listing, profileAfter });
    expect(findings).toEqual([
      { what: 'profile_written', detail: expect.stringContaining('licenses/node.txt') },
    ]);
    expect(findings[0]?.detail).toContain('%LOCALAPPDATA%\\tauri changed during the build');
  });

  test('finds nothing wrong with a folder of the profile that stays as it is', () => {
    expect(whatIsFound({ profileBefore: listing, profileAfter: listing })).toEqual([]);
  });

  test("asks for the script compiler among the build's own tools", async () => {
    const other = await listingOf('NSIS/makensis.txt', 'NSIS/old-makensis.exe');
    const folder = await listingOf('NSIS/makensis.exe/file.txt');
    for (const localTools of [null, other, folder]) {
      expect(whatIsFound({ localTools })).toEqual(['tools_not_local']);
    }
  });

  test('knows the script compiler by its name in any case of letters', async () => {
    expect(whatIsFound({ localTools: await listingOf('NSIS/MAKENSIS.EXE') })).toEqual([]);
  });
});

describe('buildSetupFile', { timeout: FILES_LIMIT_MS }, () => {
  let root: string;

  beforeEach(async () => {
    vi.stubEnv('CARGO_TARGET_DIR', undefined);
    vi.stubEnv('CARGO_BUILD_TARGET', undefined);
    root = await temporaryFolder();
  }, FILES_LIMIT_MS);

  afterEach(async () => {
    vi.unstubAllEnvs();
    await removeFolders();
  }, FILES_LIMIT_MS);

  /** The build is refused for the reason, and has made nothing under the root. */
  async function expectNothingBuilt(reason: string): Promise<void> {
    const before = await listTree(root);
    const refusal = await buildSetupFile(root).then(
      () => 'it was built',
      (error: Error) => error.message,
    );
    expect(refusal).toMatch(/^nothing was built: /);
    expect(refusal).toContain(reason);
    expect(await listTree(root)).toEqual(before);
  }

  test('refuses a bundler of another release than the template', async () => {
    await writeFiles(root, { [TEMPLATE_PATH]: TEMPLATE });
    vi.mocked(bundlerVersion).mockResolvedValueOnce('2.0.0');
    await expectNothingBuilt('bundler_release: the installed bundler is of the release 2.0.0');
  });

  test("refuses a template that is not the bundler's outside our blocks", async () => {
    const lines = TEMPLATE.split('\n');
    const place = lines.indexOf('Section Install');
    expect(place).toBeGreaterThan(0);
    await writeFiles(root, { [TEMPLATE_PATH]: lines.with(place, 'Section Setup').join('\n') });
    await expectNothingBuilt('rest_differs');
  });

  test('refuses a template that is not there', async () => {
    await expectNothingBuilt(join(root, TEMPLATE_PATH));
  });

  test('takes an empty variable of cargo for one that is not set', async () => {
    vi.stubEnv('CARGO_TARGET_DIR', '');
    await expectNothingBuilt(join(root, TEMPLATE_PATH));
  });

  test.each(['CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET'])(
    'refuses to build with %s',
    async (name) => {
      await writeFiles(root, { [TEMPLATE_PATH]: TEMPLATE });
      vi.stubEnv(name, join(root, 'elsewhere'));
      await expectNothingBuilt(`${name} is set`);
    },
  );
});

describe('the command', { timeout: COMMAND_TEST_LIMIT_MS }, () => {
  test('fails with its reason on standard error alone', async () => {
    // No PATH: a command that did not refuse could reach neither npm nor cargo.
    const env = { SystemRoot: process.env.SystemRoot, CARGO_TARGET_DIR: tmpdir() };
    const running = promisify(execFile)(process.execPath, [COMMAND], {
      env,
      timeout: RUN_LIMIT_MS,
    });
    await expect(running).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: expect.stringMatching(/^the installer build failed: .*CARGO_TARGET_DIR/),
    });
  });
});
