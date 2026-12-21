import {
  constants,
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import {
  ensureUtf8Manifests,
  manifestPath,
  UTF8_MANIFEST_TEXT,
} from '@mythori/data/database/index.ts';
import { reasonText } from '@mythori/system/processes/index.ts';
import {
  BACKEND_BUNDLE,
  LICENCE_FOLDER,
  LICENCE_TEXTS,
  NODE_PROGRAM,
  PACKAGE_ENTRIES,
  PACKAGE_PROGRAMS,
  RUNTIME_FOLDER,
  STAGE_REPORT,
  STAGED_MIGRATIONS,
  STAGED_PACKAGE,
} from '../tools/layout.ts';
import { peImports } from '../tools/pe-imports.ts';
import { isNewerLinker, vcLibrariesNeeded } from '../tools/vc-need.ts';
import type {
  ProgramImports,
  StagedFile,
  StageReport,
  StageSources,
  TreeEntry,
} from '../types/stage.ts';
import { bundleBackend } from './bundle.ts';
import { fileSha256 } from './node-program.ts';
import { emptyStageFolder, listTree, stageFolderRefusal } from './stage-folder.ts';

/** A Visual C++ library as it lies in its folder: a file name may have capital letters. */
interface Library {
  name: string;
  bytes: number;
  file: ProgramImports;
}

const JOURNAL = 'meta/_journal.json';
const PROGRAM_FILE = /\.(?:exe|dll)$/i;
const LIBRARY_FILE = /\.dll$/i;
const PROGRAM_FOLDER = posix.dirname(PACKAGE_PROGRAMS.postgres);
const PATHS_TOLD = 5;

/** The size of what stands at the path; an error that says what it is for when nothing does. */
async function sizeOf(path: string, what: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    throw new Error(`the stage needs ${what}: ${reasonText(error)}`, { cause: error });
  }
}

async function requireSources(sources: StageSources): Promise<void> {
  const { backendEntry, migrationsFolder, postgresPackage, licenceFolder } = sources;
  await sizeOf(backendEntry, "the backend's entry");
  await sizeOf(join(migrationsFolder, JOURNAL), 'the journal of the migrations');
  const migrations = await readdir(migrationsFolder);
  if (!migrations.some((name) => name.endsWith('.sql'))) {
    throw new Error(`the stage needs the migrations: ${migrationsFolder} holds no .sql file`);
  }
  for (const entry of [...PACKAGE_ENTRIES, ...Object.values(PACKAGE_PROGRAMS)]) {
    await sizeOf(join(postgresPackage, entry), 'the whole PostgreSQL package');
  }
  for (const name of LICENCE_TEXTS) {
    const path = join(licenceFolder, name);
    const bytes = await sizeOf(path, 'the licence texts');
    if (bytes === 0) {
      throw new Error(`the stage needs the licence texts: ${path} is empty`);
    }
  }
}

async function importsOf(path: string): Promise<ProgramImports> {
  const bytes = await readFile(path);
  try {
    return peImports(bytes);
  } catch (error) {
    throw new Error(`${path}: ${reasonText(error)}`, { cause: error });
  }
}

/** The libraries that lie in the folder itself, by their names in lower case. */
async function librariesIn(vcFolder: string): Promise<Map<string, Library>> {
  const libraries = new Map<string, Library>();
  for (const name of await readdir(vcFolder)) {
    if (LIBRARY_FILE.test(name)) {
      const path = join(vcFolder, name);
      const { size } = await stat(path);
      libraries.set(name.toLowerCase(), { name, bytes: size, file: await importsOf(path) });
    }
  }
  return libraries;
}

// The libraries are staged beside PostgreSQL's programs alone, where Node's would not find them.
async function requireNodeAlone(nodeProgram: string): Promise<void> {
  const { names } = vcLibrariesNeeded([await importsOf(nodeProgram)], new Map());
  if (names.length > 0) {
    throw new Error(
      `${nodeProgram} imports ${names.join(', ')}, which the stage has for PostgreSQL only`,
    );
  }
}

/** The Visual C++ libraries the PostgreSQL package needs, each fit for it. */
async function neededLibraries(sources: StageSources): Promise<Library[]> {
  const { postgresPackage, vcFolder } = sources;
  const nativeFolder = join(postgresPackage, 'native');
  const paths = (await listTree(nativeFolder))
    .filter(({ path, isFolder }) => !isFolder && PROGRAM_FILE.test(path))
    .map(({ path }) => join(nativeFolder, path));
  const files: ProgramImports[] = [];
  for (const path of paths) {
    files.push(await importsOf(path));
  }
  const libraries = await librariesIn(vcFolder);
  const given = new Map([...libraries].map(([key, { file }]) => [key, file]));
  const { names, missing, newestLinker } = vcLibrariesNeeded(files, given);
  if (missing.length > 0) {
    throw new Error(`PostgreSQL needs ${missing.join(', ')}, not found in ${vcFolder}`);
  }
  const carried = paths.find((path) => names.includes(basename(path).toLowerCase()));
  if (carried !== undefined) {
    throw new Error(`the PostgreSQL package now carries its own Visual C++ library: ${carried}`);
  }
  // None is missing here, so each name has its library.
  const needed = names.flatMap((name) => libraries.get(name) ?? []);
  for (const { name, file } of needed) {
    if (newestLinker !== null && isNewerLinker(newestLinker, file.linker)) {
      throw new Error(
        `${join(vcFolder, name)} is of ${file.linker.join('.')}, older than the linker ${newestLinker.join('.')} of PostgreSQL's programs`,
      );
    }
  }
  return needed;
}

async function writeParts(
  sources: StageSources,
  stageFolder: string,
  bundle: Uint8Array,
  libraries: readonly Library[],
): Promise<void> {
  const inStage = (path: string): string => join(stageFolder, path);
  const inPackage = (path: string): string => join(stageFolder, STAGED_PACKAGE, path);
  await mkdir(dirname(inStage(BACKEND_BUNDLE)), { recursive: true });
  await writeFile(inStage(BACKEND_BUNDLE), bundle);
  await copyFile(sources.node.program, inStage(NODE_PROGRAM));
  for (const entry of PACKAGE_ENTRIES) {
    await cp(join(sources.postgresPackage, entry), inPackage(entry), { recursive: true });
  }
  await ensureUtf8Manifests({
    initdb: inPackage(PACKAGE_PROGRAMS.initdb),
    postgres: inPackage(PACKAGE_PROGRAMS.postgres),
    pgCtl: inPackage(PACKAGE_PROGRAMS.pgCtl),
  });
  for (const { name } of libraries) {
    const target = inPackage(posix.join(PROGRAM_FOLDER, name));
    await copyFile(join(sources.vcFolder, name), target, constants.COPYFILE_EXCL);
  }
  await cp(sources.migrationsFolder, inStage(STAGED_MIGRATIONS), { recursive: true });
  await mkdir(inStage(LICENCE_FOLDER));
  for (const name of LICENCE_TEXTS) {
    await copyFile(join(sources.licenceFolder, name), inStage(posix.join(LICENCE_FOLDER, name)));
  }
}

/** What lies below the folder of a tree: each path from that folder with its size, a folder's with a slash at its end. */
function sizesBelow(tree: readonly TreeEntry[], folder: string): Map<string, number> {
  const start = folder === '' ? '' : `${folder}/`;
  const sizes = new Map<string, number>();
  for (const { path, isFolder, bytes } of tree) {
    if (path.startsWith(start)) {
      sizes.set(`${path.slice(start.length)}${isFolder ? '/' : ''}`, bytes);
    }
  }
  return sizes;
}

function requireSame(
  what: string,
  expected: ReadonlyMap<string, number>,
  staged: ReadonlyMap<string, number>,
): void {
  const paths = new Set([...expected.keys(), ...staged.keys()]);
  const different = [...paths].filter((path) => expected.get(path) !== staged.get(path));
  if (different.length > 0) {
    const told = different.slice(0, PATHS_TOLD).join(', ');
    throw new Error(`the staged ${what} differ from their source in ${different.length}: ${told}`);
  }
}

/** What the staged package is to hold: the source's entries, the manifests and the libraries. */
async function expectedPackage(
  postgresPackage: string,
  libraries: readonly Library[],
): Promise<Map<string, number>> {
  const expected = new Map<string, number>();
  for (const [path, bytes] of sizesBelow(await listTree(postgresPackage), '')) {
    const [top] = path.split('/');
    if (PACKAGE_ENTRIES.some((entry) => entry === top)) {
      expected.set(path, bytes);
    }
  }
  for (const program of Object.values(PACKAGE_PROGRAMS)) {
    expected.set(manifestPath(program), Buffer.byteLength(UTF8_MANIFEST_TEXT));
  }
  for (const { name, bytes } of libraries) {
    expected.set(posix.join(PROGRAM_FOLDER, name), bytes);
  }
  return expected;
}

/** The running backend repairs a manifest it finds otherwise, and would write into the program's folder. */
async function requireManifests(stageFolder: string, tree: readonly TreeEntry[]): Promise<void> {
  const times = new Map(tree.map(({ path, mtimeNs }) => [path, mtimeNs]));
  for (const program of Object.values(PACKAGE_PROGRAMS)) {
    const path = posix.join(STAGED_PACKAGE, program);
    const manifest = manifestPath(path);
    const text = await readFile(join(stageFolder, manifest), 'utf8');
    if (text !== UTF8_MANIFEST_TEXT) {
      throw new Error(`the staged ${manifest} has another text than it was given`);
    }
    const programTime = times.get(path);
    const manifestTime = times.get(manifest);
    const isOlder =
      programTime === undefined || manifestTime === undefined || programTime < manifestTime;
    if (isOlder) {
      throw new Error(`the staged ${path} is older than its manifest`);
    }
  }
}

/** Reads the stage back against its sources; returns every file the installer is to carry. */
async function checkedFiles(
  sources: StageSources,
  stageFolder: string,
  libraries: readonly Library[],
): Promise<StagedFile[]> {
  const nodeSha256 = await fileSha256(join(stageFolder, NODE_PROGRAM));
  if (nodeSha256 !== sources.node.sha256) {
    throw new Error(
      `the staged ${NODE_PROGRAM} has the sha256 ${nodeSha256} in place of ${sources.node.sha256}`,
    );
  }
  const tree = await listTree(stageFolder);
  const expected = await expectedPackage(sources.postgresPackage, libraries);
  requireSame('PostgreSQL files', expected, sizesBelow(tree, STAGED_PACKAGE));
  const migrations = sizesBelow(await listTree(sources.migrationsFolder), '');
  requireSame('migrations', migrations, sizesBelow(tree, STAGED_MIGRATIONS));
  await requireManifests(stageFolder, tree);
  const carried = [`${RUNTIME_FOLDER}/`, `${LICENCE_FOLDER}/`];
  return tree
    .filter(({ path, isFolder }) => !isFolder && carried.some((folder) => path.startsWith(folder)))
    .map(({ path, bytes }) => ({ path, bytes }));
}

/**
 * Puts the program's files together in the stage folder, for an installer to carry. Every source
 * is checked before the first write, so a refusal leaves an earlier stage as it was. After it the
 * folder is emptied; a build that fails from there on leaves it without its stage.json.
 */
export async function buildStage(
  givenSources: StageSources,
  stageFolder: string,
): Promise<StageReport> {
  // Copied before the first wait: the caller's object may change while the stage is built.
  const sources = structuredClone(givenSources);
  await requireSources(sources);
  await requireNodeAlone(sources.node.program);
  const libraries = await neededLibraries(sources);
  const refusal = await stageFolderRefusal(stageFolder);
  if (refusal !== null) {
    throw new Error(refusal);
  }
  const bundle = await bundleBackend(sources.backendEntry, sources.repositoryRoot);

  await emptyStageFolder(stageFolder);
  await writeParts(sources, stageFolder, bundle, libraries);
  const files = await checkedFiles(sources, stageFolder, libraries);
  const { version, sha256 } = sources.node;
  const report: StageReport = {
    node: { version, sha256 },
    vcLibraries: { folder: sources.vcFolder, names: libraries.map(({ name }) => name) },
    files,
    totalBytes: files.reduce((total, { bytes }) => total + bytes, 0),
  };
  await writeFile(join(stageFolder, STAGE_REPORT), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}
