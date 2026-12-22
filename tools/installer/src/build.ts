import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, posix } from 'node:path';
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
  runBuild,
  TAURI_BUILD_LIMIT_MS,
  treeOrNull,
} from './system/tauri-build.ts';
import { checkInstallerScript } from './tools/installer-script.ts';
import { peImports } from './tools/pe-imports.ts';
import { peManifest } from './tools/pe-manifest.ts';
import { rightsFinding } from './tools/setup-rights.ts';
import { checkTemplate, releaseFinding } from './tools/template.ts';
import { VC_LIBRARY_PREFIXES } from './tools/vc-need.ts';
import type { BuildEvidence, Finding, InstallerReport } from './types/installer.ts';
import type { TreeEntry } from './types/stage.ts';

// Either one moves what cargo builds away from where the results are looked for.
const TARGET_VARIABLES = ['CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET'] as const;
const SETTINGS_FILE = 'tauri.installer.conf.json';
const PROGRAM_FILE = 'mythori-shell.exe';
const SCRIPT_COMPILER = 'makensis.exe';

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

function isScriptCompiler({ path, isFolder }: TreeEntry): boolean {
  return !isFolder && posix.basename(path).toLowerCase() === SCRIPT_COMPILER;
}

function toolsFinding({ localTools }: BuildEvidence): Finding | null {
  if (localTools?.some(isScriptCompiler)) {
    return null;
  }
  const detail = `there is no ${SCRIPT_COMPILER} in apps/shell/target/.tauri, so the setup file was made with tools from elsewhere`;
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
    throw new Error(`${templateFile} could not be read: ${reasonText(error)}`, { cause: error });
  }
  const findings = checkTemplate(text);
  if (findings.length > 0) {
    throw new Error(findings.map(textOf).join('; '));
  }
  return text;
}

/** Builds the setup file from this repository and reads back what was built. */
export async function buildSetupFile(repositoryRoot: string): Promise<InstallerReport> {
  const shell = join(repositoryRoot, 'apps', 'shell');
  let templateText: string;
  try {
    templateText = await checkedTemplate(join(shell, 'installer', 'installer.nsi'));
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
  const args = [bundler, 'build', '--config', SETTINGS_FILE];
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
    localTools: await treeOrNull(join(target, '.tauri')),
  });
  return {
    installer,
    bytes: setupFile.length,
    stageBytes: stage.totalBytes,
    stageFiles: stage.files.length,
    findings,
  };
}

/** Builds this repository's setup file; the report is the one line on standard output. */
async function runCommand(): Promise<void> {
  try {
    const report = await buildSetupFile(fileURLToPath(new URL('../../..', import.meta.url)));
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (report.findings.length > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`the installer build failed: ${reasonText(error)}\n`);
    process.exitCode = 1;
  }
}

// Only when Node was started with this file: a test imports it and builds nothing.
const started = process.argv[1];
const isStarted =
  started !== undefined &&
  realpathSync.native(started) === realpathSync.native(fileURLToPath(import.meta.url));
if (isStarted) {
  await runCommand();
}
