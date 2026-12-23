import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reasonText } from '@mythori/system/processes/index.ts';
import { stageSources } from './system/sources.ts';
import { buildStage } from './system/stage.ts';
import { listTree } from './system/stage-folder.ts';
import {
  builtScript,
  bundlerVersion,
  firstDifference,
  newSetupFile,
  profileTools,
  readFailure,
  runBuild,
  TAURI_BUILD_LIMIT_MS,
} from './system/tauri-build.ts';
import { checkInstallerScript } from './tools/installer-script.ts';
import { peImports } from './tools/pe-imports.ts';
import { peManifest } from './tools/pe-manifest.ts';
import { rightsFinding } from './tools/setup-rights.ts';
import { checkTemplate, releaseFinding } from './tools/template.ts';
import { VC_LIBRARY_PREFIXES } from './tools/vc-need.ts';
import type { BuildEvidence, Finding, InstallerReport } from './types/installer.ts';

// Any one of them moves what cargo builds away from where the results are looked for.
const TARGET_VARIABLES = [
  'CARGO_TARGET_DIR',
  'CARGO_BUILD_TARGET_DIR',
  'CARGO_BUILD_TARGET',
] as const;
const SETTINGS_FILE = 'tauri.installer.conf.json';
const PROGRAM_FILE = 'mythori-shell.exe';

/** A line that defines or removes a symbol: NSIS takes the word in any case of letters. */
const DEFINITION = /^!(?:define|undef)(?:[ \t]|$)/i;
const TOOLS_SYMBOL = 'additionalpluginspath';
const TOOLS_LINE = /^!define ADDITIONALPLUGINSPATH "([^"]*)"$/;
const DRIVE = /^[A-Za-z]:[\\/]/;

/** The one setting of the bundler that is read before a build. The file may hold any JSON. */
interface Settings {
  bundle?: { useLocalToolsDir?: unknown } | null;
}

function textOf({ what, detail }: Finding): string {
  return `${what}: ${detail}`;
}

/** One for each Visual C++ library the program needs: the setup file puts none beside it. */
function libraryFindings(program: Uint8Array): Finding[] {
  const { imports } = peImports(program);
  if (imports.length === 0) {
    throw new Error('the built program names no library, so its imports were not read');
  }
  const libraries = imports.filter((name) =>
    VC_LIBRARY_PREFIXES.some((prefix) => name.startsWith(prefix)),
  );
  return libraries.map((name) => ({ what: 'shell_library', detail: name }));
}

function stageFinding({ stageBefore, stageAfter }: BuildEvidence): Finding | null {
  const path = firstDifference(stageBefore, stageAfter);
  return path === null ? null : { what: 'stage_changed', detail: path };
}

function profileFinding({ profileBefore, profileAfter }: BuildEvidence): Finding | null {
  const hasComeOrGone = (profileBefore === null) !== (profileAfter === null);
  const path = firstDifference(profileBefore ?? [], profileAfter ?? []);
  if (!hasComeOrGone && path === null) {
    return null;
  }
  const place = path === null ? '' : `, at ${path}`;
  return {
    what: 'profile_written',
    detail: `%LOCALAPPDATA%\\tauri changed during the build${place}`,
  };
}

/** Whether the path begins with a drive and names something below the folder. */
function isBelow(path: string, folder: string): boolean {
  const start = `${win32.resolve(folder)}\\`.toLowerCase();
  return DRIVE.test(path) && win32.resolve(path).toLowerCase().startsWith(start);
}

// The bundler writes into this line the plugins' folder of the tools it runs the script compiler
// from. A listing of the tools' folder would also find the tools of an earlier build.
function toolsFinding({ script, toolsFolder }: BuildEvidence): Finding | null {
  const lines = script.scriptText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => DEFINITION.test(line) && line.toLowerCase().includes(TOOLS_SYMBOL));
  const path = TOOLS_LINE.exec(lines[0] ?? '')?.[1];
  if (lines.length !== 1 || path === undefined) {
    const detail = `the script holds ${lines.length} lines that define or remove ADDITIONALPLUGINSPATH, and exactly one of the form !define ADDITIONALPLUGINSPATH "<path>" was expected`;
    return { what: 'tools_not_local', detail };
  }
  if (isBelow(path, toolsFolder)) {
    return null;
  }
  const detail = `the bundler took its tools from ${path}, not from below ${toolsFolder}`;
  return { what: 'tools_not_local', detail };
}

/** What the evidence of a finished build shows to be wrong with it. */
export function buildFindings(evidence: BuildEvidence): Finding[] {
  const others = [
    rightsFinding(peManifest(evidence.setupFile)),
    ...libraryFindings(evidence.program),
    stageFinding(evidence),
    profileFinding(evidence),
    toolsFinding(evidence),
  ];
  return [
    ...checkInstallerScript(evidence.script),
    ...others.filter((finding) => finding !== null),
  ];
}

/** The text of the template, once nothing speaks against a build. */
async function checkedTemplate(templateFile: string): Promise<string> {
  const variable = TARGET_VARIABLES.find((name) => (process.env[name] ?? '') !== '');
  if (variable !== undefined) {
    throw new Error(
      `${variable} is set, and the build's results are looked for under apps/shell/target`,
    );
  }
  const release = releaseFinding(await bundlerVersion());
  if (release !== null) {
    throw new Error(textOf(release));
  }
  let text: string;
  try {
    text = await readFile(templateFile, 'utf8');
  } catch (error) {
    throw readFailure(templateFile, error);
  }
  const findings = checkTemplate(text);
  if (findings.length > 0) {
    throw new Error(findings.map(textOf).join('; '));
  }
  return text;
}

/** Refuses settings by which the bundler would put its tools outside the repository. */
async function requireLocalTools(settingsFile: string): Promise<void> {
  let settings: Settings | null;
  try {
    settings = JSON.parse(await readFile(settingsFile, 'utf8'));
  } catch (error) {
    throw readFailure(settingsFile, error);
  }
  if (settings?.bundle?.useLocalToolsDir !== true) {
    throw new Error(
      `apps/shell/${SETTINGS_FILE} does not set bundle.useLocalToolsDir to true: the bundler would put its tools into the user's profile`,
    );
  }
}

/** Builds the setup file from this repository and reads back what was built. */
export async function buildSetupFile(repositoryRoot: string): Promise<InstallerReport> {
  const shell = join(repositoryRoot, 'apps', 'shell');
  let templateText: string;
  try {
    templateText = await checkedTemplate(join(shell, 'installer', 'installer.nsi'));
    await requireLocalTools(join(shell, SETTINGS_FILE));
  } catch (error) {
    throw new Error(`nothing was built: ${reasonText(error)}`, { cause: error });
  }

  const target = join(shell, 'target');
  const stageFolder = join(target, 'stage');
  const stage = await buildStage(await stageSources(repositoryRoot), stageFolder);

  const stageBefore = await listTree(stageFolder);
  const profileBefore = await profileTools();
  const sinceMs = Date.now();
  const bundler = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
  // The bundler hands what follows the two dashes to cargo, which then keeps the committed
  // versions or fails.
  const args = [bundler, 'build', '--config', SETTINGS_FILE, '--', '--locked'];
  await runBuild(process.execPath, args, shell, TAURI_BUILD_LIMIT_MS);

  const release = join(target, 'release');
  const scriptFolder = join(release, 'nsis', 'x64');
  const scriptText = await builtScript(join(scriptFolder, 'installer.nsi'), sinceMs);
  const installer = await newSetupFile(join(release, 'bundle', 'nsis'), sinceMs);
  const setupFile = await readFile(installer);
  const programFile = join(release, PROGRAM_FILE);
  const findings = buildFindings({
    script: { scriptText, scriptFolder, templateText, stage, stageFolder, programFile },
    setupFile,
    program: await readFile(programFile),
    stageBefore,
    stageAfter: await listTree(stageFolder),
    profileBefore,
    profileAfter: await profileTools(),
    toolsFolder: join(target, '.tauri'),
  });
  return {
    installer,
    bytes: setupFile.length,
    stageBytes: stage.totalBytes,
    stageFiles: stage.files.length,
    findings,
  };
}

/** Builds the repository's setup file; the report is the one line on standard output. */
export async function runCommand(repositoryRoot: string): Promise<void> {
  try {
    const report = await buildSetupFile(repositoryRoot);
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (report.findings.length > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`the installer build failed: ${reasonText(error)}\n`);
    process.exitCode = 1;
  }
}

/** Whether Node was started with this file: a test imports it and builds nothing. */
function isStarted(): boolean {
  const started = process.argv[1];
  if (started === undefined) {
    return false;
  }
  let file: string;
  try {
    file = realpathSync.native(started);
  } catch (error) {
    // Started with a program written out on the command line, Node has that one's first argument
    // here, and it may name no file.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
  return file === realpathSync.native(fileURLToPath(import.meta.url));
}

if (isStarted()) {
  await runCommand(fileURLToPath(new URL('../../..', import.meta.url)));
}
