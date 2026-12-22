import { execFile } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildFindings, buildSetupFile, runCommand } from '../src/build.ts';
import { stageSources } from '../src/system/sources.ts';
import { buildStage } from '../src/system/stage.ts';
import { listTree } from '../src/system/stage-folder.ts';
import {
  bundlerVersion,
  profileTools,
  runBuild,
  TAURI_BUILD_LIMIT_MS,
} from '../src/system/tauri-build.ts';
import type { BuildEvidence } from '../src/types/installer.ts';
import type { StageReport, StageSources, TreeEntry } from '../src/types/stage.ts';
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
const SETTINGS_PATH = 'apps/shell/tauri.installer.conf.json';
const SHELL = 'C:\\work\\apps\\shell';
const STAGE_FOLDER = `${SHELL}\\target\\stage`;
const SCRIPT_FOLDER = `${SHELL}\\target\\release\\nsis\\x64`;
const PROGRAM_FILE = `${SHELL}\\target\\release\\mythori-shell.exe`;
const TOOLS_FOLDER = `${SHELL}\\target\\.tauri`;
/** Where the bundler's plugins lie below the folder of its tools. */
const PLUGINS = 'NSIS\\Plugins\\x86-unicode\\additional';
const TOOLS_LINE = toolsLine(`${TOOLS_FOLDER}\\${PLUGINS}`);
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

// Everything runs as it does, until a test puts a made bundler, a made stage or another release of
// the bundler in its place.
vi.mock('../src/system/tauri-build.ts', { spy: true });
vi.mock('../src/system/stage.ts', { spy: true });
vi.mock('../src/system/sources.ts', { spy: true });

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

/** The line in which the bundler names the plugins' folder of the tools it runs. */
function toolsLine(path: string): string {
  return `!define ADDITIONALPLUGINSPATH "${path}"`;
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
        scriptText: [TOOLS_LINE, ...SCRIPT_LINES].join('\n'),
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
      toolsFolder: TOOLS_FOLDER,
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
    const lines = SCRIPT_LINES.filter((line) => !isNodeLine(line));
    const scriptText = [TOOLS_LINE, ...lines].join('\n');
    expect(whatIsFound({ script: { ...clean.script, scriptText } })).toEqual(['not_installed']);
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

  /** What is wrong with a build whose script holds these lines in place of the one on its tools. */
  function toolsFaults(lines: readonly string[], toolsFolder = TOOLS_FOLDER): string[] {
    const scriptText = [...lines, ...SCRIPT_LINES].join('\n');
    const findings = buildFindings({
      ...clean,
      script: { ...clean.script, scriptText },
      toolsFolder,
    });
    expect(findings.filter(({ what }) => what !== 'tools_not_local')).toEqual([]);
    return findings.map(({ detail }) => detail);
  }

  test.each<[string, string[]]>([
    ['as the bundler writes it', [TOOLS_LINE]],
    ['with a carriage return at its end', [`${TOOLS_LINE}\r`]],
    ['indented', [`  \t${TOOLS_LINE}`]],
    [
      'with its path in lower case and forward slashes',
      [toolsLine(`${TOOLS_FOLDER}\\${PLUGINS}`.toLowerCase().replaceAll('\\', '/'))],
    ],
    ['beside a comment on it', [TOOLS_LINE, `; ${toolsLine('C:\\x')}`]],
    ['beside a line on another symbol', [TOOLS_LINE, '!define OTHER "C:\\x"']],
  ])("takes the line on the build's own tools: %s", (_name, lines) => {
    expect(toolsFaults(lines)).toEqual([]);
  });

  test.each([
    ["the user's profile", `C:\\Users\\x\\AppData\\Local\\tauri\\${PLUGINS}`],
    ['another folder of the target folder', `${SHELL}\\target\\other\\${PLUGINS}`],
    ['a folder whose name only begins alike', `${TOOLS_FOLDER}2\\NSIS`],
    ['the tools folder itself', TOOLS_FOLDER],
    ['a folder above it', `${TOOLS_FOLDER}\\..\\..\\x`],
    ['no folder', ''],
  ])('finds tools from elsewhere: %s', (_name, path) => {
    expect(toolsFaults([toolsLine(path)])).toEqual([
      `the bundler took its tools from ${path}, not from below ${TOOLS_FOLDER}`,
    ]);
  });

  test('finds tools named without a drive, wherever the build runs', () => {
    const toolsFolder = win32.resolve(process.cwd(), 'tools');
    expect(toolsFaults([toolsLine('tools\\NSIS')], toolsFolder)).toEqual([
      `the bundler took its tools from tools\\NSIS, not from below ${toolsFolder}`,
    ]);
  });

  test.each<[string, string[], number]>([
    ['the line left out', [], 0],
    ['the line twice', [TOOLS_LINE, TOOLS_LINE], 2],
    ['without quotes', [TOOLS_LINE.replaceAll('"', '')], 1],
    ['in single quotes', [TOOLS_LINE.replaceAll('"', "'")], 1],
    ['the word in capitals', [TOOLS_LINE.replace('!define', '!DEFINE')], 1],
    ['a comment after the value', [`${TOOLS_LINE} ; a note`], 1],
    ['set again later', [TOOLS_LINE, '!define /redef ADDITIONALPLUGINSPATH "C:\\x"'], 2],
    ['set again in other letters', [TOOLS_LINE, '!DEFINE /redef additionalpluginspath "C:\\x"'], 2],
    ['taken back', [TOOLS_LINE, '!undef ADDITIONALPLUGINSPATH'], 2],
    ['taken back in other letters', [TOOLS_LINE, '!UNDEF additionalpluginspath'], 2],
    ['its name in quotes', [TOOLS_LINE, '!define "ADDITIONALPLUGINSPATH" "C:\\x"'], 2],
  ])('finds what is not the one line on the tools: %s', (_name, lines, count) => {
    expect(toolsFaults(lines)).toEqual([
      `the script holds ${count} lines that define or remove ADDITIONALPLUGINSPATH, and exactly one of the form !define ADDITIONALPLUGINSPATH "<path>" was expected`,
    ]);
  });
});

describe('buildSetupFile', { timeout: FILES_LIMIT_MS }, () => {
  let root: string;

  beforeEach(async () => {
    vi.stubEnv('CARGO_TARGET_DIR', undefined);
    vi.stubEnv('CARGO_BUILD_TARGET_DIR', undefined);
    vi.stubEnv('CARGO_BUILD_TARGET', undefined);
    root = await temporaryFolder();
  }, FILES_LIMIT_MS);

  afterEach(async () => {
    vi.unstubAllEnvs();
    await removeFolders();
  }, FILES_LIMIT_MS);

  /** The build is refused for the reason, and has made nothing under the root; gives the refusal. */
  async function expectNothingBuilt(reason: string): Promise<Error> {
    const before = await listTree(root);
    const refusal = await buildSetupFile(root).then(
      () => new Error('it was built'),
      (error: Error) => error,
    );
    expect(refusal.message).toMatch(/^nothing was built: /);
    expect(refusal.message).toContain(reason);
    expect(await listTree(root)).toEqual(before);
    return refusal;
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

  test.each(['CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET_DIR', 'CARGO_BUILD_TARGET'])(
    'refuses to build with %s',
    async (name) => {
      await writeFiles(root, { [TEMPLATE_PATH]: TEMPLATE });
      vi.stubEnv(name, join(root, 'elsewhere'));
      await expectNothingBuilt(`${name} is set`);
    },
  );

  test.each([
    '{"bundle":{}}',
    '{"bundle":{"useLocalToolsDir":false}}',
    '{"bundle":{"useLocalToolsDir":"true"}}',
    '{"bundle":{"useLocalToolsDir":1}}',
    '{}',
    '{"bundle":null}',
    '{"bundle":[]}',
    '{"bundle":"x"}',
    '[]',
    'null',
    '7',
    '"text"',
    'true',
  ])("refuses settings that do not keep the bundler's tools local: %s", async (settings) => {
    await writeFiles(root, { [TEMPLATE_PATH]: TEMPLATE, [SETTINGS_PATH]: settings });
    await expectNothingBuilt(
      "apps/shell/tauri.installer.conf.json does not set bundle.useLocalToolsDir to true: the bundler would put its tools into the user's profile",
    );
  });

  test('refuses settings that are not JSON', async () => {
    await writeFiles(root, { [TEMPLATE_PATH]: TEMPLATE, [SETTINGS_PATH]: '{"bundle":' });
    const refusal = await expectNothingBuilt(`${join(root, SETTINGS_PATH)} could not be read`);
    expect(refusal).toMatchObject({ cause: { cause: expect.any(SyntaxError) } });
  });

  test('refuses settings that are not there', async () => {
    await writeFiles(root, { [TEMPLATE_PATH]: TEMPLATE });
    const refusal = await expectNothingBuilt(`${join(root, SETTINGS_PATH)} could not be read`);
    expect(refusal).toMatchObject({ cause: { cause: { code: 'ENOENT' } } });
  });
});

/** What a made bundler does otherwise than a good one. */
interface MadeBuild {
  /** The folder its script names for its tools. */
  toolsFolder?: string;
  /** The file it leaves as an earlier build made it, from the shell's folder. */
  oldPath?: string;
  /** It adds a byte to a file of the stage. */
  isStageTouched?: boolean;
}

describe.skipIf(process.platform !== 'win32')('with a made stage and a made bundler', () => {
  const SCRIPT_PATH = 'target/release/nsis/x64/installer.nsi';
  const SETUP_PATH = 'target/release/bundle/nsis/Mythori_0.1.0_x64-setup.exe';
  const PROGRAM_PATH = 'target/release/mythori-shell.exe';
  const SETUP_FILE = setupFileOf('asInvoker');
  const AFTER_START_MS = 5;
  const HOUR_MS = 3_600_000;
  // A file written right after a reading of Date.now() can carry an earlier time, by up to 1 ms.
  // The files get a time of their own, and the pause puts any reading after the build past it.
  const PAUSE_MS = 50;

  let root: string;
  let shell: string;

  beforeEach(async () => {
    vi.stubEnv('CARGO_TARGET_DIR', undefined);
    vi.stubEnv('CARGO_BUILD_TARGET_DIR', undefined);
    vi.stubEnv('CARGO_BUILD_TARGET', undefined);
    root = await temporaryFolder();
    shell = join(root, 'apps', 'shell');
    await writeFiles(root, {
      [TEMPLATE_PATH]: TEMPLATE,
      [SETTINGS_PATH]: '{"bundle":{"useLocalToolsDir":true}}',
    });
    // The made stage reads no source.
    vi.mocked(stageSources).mockResolvedValue({} as StageSources);
    vi.mocked(buildStage).mockImplementation(async () => {
      const files = Object.fromEntries(PATHS.map((path) => [path, 'x']));
      await writeFiles(join(shell, 'target', 'stage'), files);
      return STAGE;
    });
    vi.mocked(profileTools).mockResolvedValue(null);
    bundleWith({});
  }, FILES_LIMIT_MS);

  afterEach(async () => {
    // Back to what each of them does by itself.
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    await removeFolders();
  }, FILES_LIMIT_MS);

  /** Puts a made bundler in place of the real one. */
  function bundleWith({
    toolsFolder = '.tauri',
    oldPath,
    isStageTouched = false,
  }: MadeBuild): void {
    vi.mocked(runBuild).mockImplementation(async () => {
      const startedAtMs = Date.now();
      const target = join(shell, 'target');
      const script = filledTemplate(TEMPLATE, {
        stageFolder: join(target, 'stage'),
        scriptFolder: join(target, 'release', 'nsis', 'x64'),
        programFile: join(shell, PROGRAM_PATH),
        paths: PATHS,
      });
      const files = {
        [SCRIPT_PATH]: [toolsLine(join(target, toolsFolder, PLUGINS)), ...script].join('\n'),
        [SETUP_PATH]: SETUP_FILE,
        [PROGRAM_PATH]: peFile({ imports: ['kernel32.dll'] }),
      };
      await writeFiles(shell, files);
      for (const path of Object.keys(files)) {
        const time = new Date(startedAtMs + (path === oldPath ? -HOUR_MS : AFTER_START_MS));
        await utimes(join(shell, path), time, time);
      }
      if (isStageTouched) {
        await appendFile(join(target, 'stage', 'runtime', 'node.exe'), 'x');
      }
      await delay(PAUSE_MS);
    });
  }

  function cleanReport(): object {
    return {
      installer: join(shell, SETUP_PATH),
      bytes: SETUP_FILE.length,
      stageBytes: PATHS.length,
      stageFiles: PATHS.length,
      findings: [],
    };
  }

  describe('buildSetupFile after its refusals', { timeout: FILES_LIMIT_MS }, () => {
    async function whatIsFound(): Promise<string[]> {
      const { findings } = await buildSetupFile(root);
      return findings.map(({ what }) => what);
    }

    test('reports what the bundler made, with the versions of the lock file kept', async () => {
      expect(await buildSetupFile(root)).toEqual(cleanReport());
      const cli = expect.stringMatching(/tauri\.js$/);
      const args = [cli, 'build', '--config', 'tauri.installer.conf.json', '--', '--locked'];
      expect(vi.mocked(runBuild).mock.calls).toEqual([
        [process.execPath, args, shell, TAURI_BUILD_LIMIT_MS],
      ]);
    });

    test('lists the stage again after the build', async () => {
      bundleWith({ isStageTouched: true });
      expect(await whatIsFound()).toEqual(['stage_changed']);
    });

    test('reads the profile again after the build', async () => {
      vi.mocked(profileTools).mockResolvedValueOnce(null).mockResolvedValueOnce([]);
      expect(await whatIsFound()).toEqual(['profile_written']);
    });

    test('refuses a script of an earlier build', async () => {
      bundleWith({ oldPath: SCRIPT_PATH });
      await expect(buildSetupFile(root)).rejects.toThrow('is older than this build');
    });

    test('refuses a setup file of an earlier build', async () => {
      bundleWith({ oldPath: SETUP_PATH });
      await expect(buildSetupFile(root)).rejects.toThrow('0 new setup files');
    });

    test("holds the bundler's tools against the folder of this repository", async () => {
      bundleWith({ toolsFolder: 'other' });
      expect(await whatIsFound()).toEqual(['tools_not_local']);
    });
  });

  describe('runCommand', { timeout: FILES_LIMIT_MS }, () => {
    let output: string[];

    beforeEach(() => {
      output = [];
      vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
        output.push(String(text));
        return true;
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      process.exitCode = undefined;
    });

    test('prints the report as one line', async () => {
      await runCommand(root);
      expect(output).toEqual([expect.stringMatching(/^[^\n]+\n$/)]);
      expect(JSON.parse(output.join(''))).toEqual(cleanReport());
      expect(process.exitCode).toBeUndefined();
    });

    test('ends with exit code 1 for a finding, and prints it', async () => {
      bundleWith({ toolsFolder: 'other' });
      await runCommand(root);
      expect(output).toEqual([expect.stringMatching(/^[^\n]+\n$/)]);
      expect(JSON.parse(output.join(''))).toMatchObject({
        findings: [{ what: 'tools_not_local' }],
      });
      expect(process.exitCode).toBe(1);
    });
  });
});

describe('the command', { timeout: COMMAND_TEST_LIMIT_MS }, () => {
  // No PATH: a command that did not refuse could reach neither npm nor cargo.
  const options = {
    env: { SystemRoot: process.env.SystemRoot, CARGO_TARGET_DIR: tmpdir() },
    timeout: RUN_LIMIT_MS,
  };

  test('fails with its reason on standard error alone', async () => {
    const running = promisify(execFile)(process.execPath, [COMMAND], options);
    await expect(running).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: expect.stringMatching(/^the installer build failed: .*CARGO_TARGET_DIR/),
    });
  });

  test('does not start when another program imports it, whatever that one was given', async () => {
    const program = `await import(${JSON.stringify(pathToFileURL(COMMAND).href)})`;
    const args = ['--input-type=module', '-e', program, 'nofile'];
    const { stdout } = await promisify(execFile)(process.execPath, args, options);
    expect(stdout).toBe('');
  });
});
