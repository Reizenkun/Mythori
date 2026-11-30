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
const BIOME_SCRIPT = createRequire(import.meta.url).resolve('@biomejs/biome/bin/biome');
const CONFIG_FILE = 'biome.jsonc';
const PLUGINS_FOLDER = 'tools/lint/plugins';

// Biome exits 1 when a diagnostic is an error; any other code means the run itself failed.
const EXIT_CODES_OF_A_FINISHED_RUN = [0, 1];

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
    BIOME_SCRIPT,
    'lint',
    '--reporter=json',
    '--max-diagnostics=none',
    '--vcs-enabled=false',
    '.',
  ];
  const result = spawnSync(process.execPath, biomeArguments, { cwd: tree, encoding: 'utf8' });
  if (result.error !== undefined) {
    throw new Error(`Biome did not start: ${result.error.message}`);
  }
  const hasFinished =
    result.status !== null && EXIT_CODES_OF_A_FINISHED_RUN.includes(result.status);
  if (!hasFinished) {
    throw new Error(`Biome exited with ${result.status}:\n${result.stderr}`);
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
