import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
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

// Biome exits 1 when a diagnostic is an error; any other code means the run itself failed.
const EXIT_CODES_OF_A_FINISHED_RUN = [0, 1];

// Biome runs from the repository root so that the root config and its plugins apply; a plugin
// missing from that config is then missing here too. The tree lies outside the repository,
// so the fixtures never enter the real tree.
export function lintTree(files: Record<string, string>): PluginDiagnostic[] {
  const folder = mkdtempSync(join(tmpdir(), 'mythori-lint-'));
  try {
    writeTree(folder, files);
    const report = runBiome(folder);
    return pluginDiagnostics(report, folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function writeTree(folder: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const filePath = join(folder, path);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
  }
}

function runBiome(folder: string): BiomeReport {
  const biomeArguments = [
    BIOME_SCRIPT,
    'lint',
    '--reporter=json',
    '--max-diagnostics=none',
    folder,
  ];
  const result = spawnSync(process.execPath, biomeArguments, {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
  });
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

function pluginDiagnostics(report: BiomeReport, folder: string): PluginDiagnostic[] {
  const diagnostics: PluginDiagnostic[] = [];
  for (const diagnostic of report.diagnostics) {
    if (diagnostic.category !== 'plugin') {
      continue;
    }
    const path = relative(folder, diagnostic.location.path).split(sep).join('/');
    diagnostics.push({ path, line: diagnostic.location.start.line, message: diagnostic.message });
  }
  return diagnostics;
}
