import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

type PluginDiagnostic = { path: string; line: number; message: string };

type BiomeDiagnostic = {
  category: string;
  message: string;
  location: { path: string; start: { line: number } };
};

type BiomeReport = { diagnostics: BiomeDiagnostic[] };

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
// The native program, found as Biome's launcher finds it, from Biome's own package. The launcher
// is a script that starts the program: a limit on it would end the script and leave the program
// running. Its case of Linux with musl is left out: the repository runs on Windows and on Linux
// with glibc.
const BIOME_LAUNCHER = createRequire(import.meta.url).resolve('@biomejs/biome/bin/biome');
const BIOME_FILE = process.platform === 'win32' ? 'biome.exe' : 'biome';
const BIOME_PROGRAM = createRequire(BIOME_LAUNCHER).resolve(
  `@biomejs/cli-${process.platform}-${process.arch}/${BIOME_FILE}`,
);
const CONFIG_FILE = 'biome.jsonc';
const PLUGINS_FOLDER = 'tools/lint/plugins';

// Biome exits 1 when a diagnostic is an error; any other code means the run itself failed.
const EXIT_CODES_OF_A_FINISHED_RUN = [0, 1];

// How long Biome may run over a small tree before it is ended by force. Measured on a machine in
// use at 0.6 to 1.6 s; a busy one has stretched other readings about 100 times.
const BIOME_LIMIT_MS = 300_000;
// Above Biome's own limit, so a run that hangs ends with Biome's reason. For the hooks and tests
// that call lintTree: the runner fails one that returned past its limit.
export const LINT_TREE_TIMEOUT_MS = BIOME_LIMIT_MS + 60_000;
// How much Biome may print before it is ended; the reports of these trees are far below it.
const BIOME_OUTPUT_LIMIT_BYTES = 1024 * 1024;

// The globs of a plugin entry hold only below the folder of the config, so the tree gets a copy
// of the repository's config and plugins and Biome runs inside it; a plugin missing from that
// config is then missing here too. The tree lies outside the repository, so the fixtures never
// enter the real tree.
export function lintTree(files: Record<string, string>, parent?: string): PluginDiagnostic[] {
  const folder = mkdtempSync(join(tmpdir(), 'mythori-lint-'));
  const tree = parent === undefined ? folder : join(folder, parent);
  try {
    writeTree(tree, files);
    copyLintConfig(tree);
    const report = runBiome(tree);
    return pluginDiagnostics(report, tree);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function writeTree(tree: string, files: Record<string, string>): void {
  mkdirSync(tree, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    const filePath = join(tree, path);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
  }
}

function copyLintConfig(tree: string): void {
  cpSync(join(REPOSITORY_ROOT, CONFIG_FILE), join(tree, CONFIG_FILE));
  cpSync(join(REPOSITORY_ROOT, PLUGINS_FOLDER), join(tree, PLUGINS_FOLDER), { recursive: true });
}

function runBiome(tree: string): BiomeReport {
  const biomeArguments = [
    'lint',
    '--reporter=json',
    '--max-diagnostics=none',
    '--vcs-enabled=false',
    '.',
  ];
  const result = spawnSync(BIOME_PROGRAM, biomeArguments, {
    cwd: tree,
    encoding: 'utf8',
    timeout: BIOME_LIMIT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: BIOME_OUTPUT_LIMIT_BYTES,
  });
  const errorCode =
    result.error !== undefined && 'code' in result.error ? result.error.code : undefined;
  if (errorCode === 'ETIMEDOUT') {
    const printed = result.stderr === '' ? '' : `:\n${result.stderr}`;
    const message = `Biome did not end within ${BIOME_LIMIT_MS} ms and was cut off${printed}`;
    throw new Error(message, { cause: result.error });
  }
  if (errorCode === 'ENOBUFS') {
    const message = `Biome printed more than ${BIOME_OUTPUT_LIMIT_BYTES} bytes and was ended`;
    throw new Error(message, { cause: result.error });
  }
  if (result.error !== undefined) {
    throw new Error(`Biome did not start: ${result.error.message}`);
  }
  const hasFinished =
    result.status !== null && EXIT_CODES_OF_A_FINISHED_RUN.includes(result.status);
  if (!hasFinished) {
    throw new Error(`Biome exited with ${result.status ?? result.signal}:\n${result.stderr}`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`Biome printed no JSON report:\n${result.stderr}`);
  }
}

function pluginDiagnostics(report: BiomeReport, tree: string): PluginDiagnostic[] {
  const diagnostics: PluginDiagnostic[] = [];
  for (const diagnostic of report.diagnostics) {
    if (diagnostic.category !== 'plugin') {
      continue;
    }
    const absolutePath = resolve(tree, diagnostic.location.path);
    const path = relative(tree, absolutePath).split(sep).join('/');
    diagnostics.push({ path, line: diagnostic.location.start.line, message: diagnostic.message });
  }
  return diagnostics;
}
