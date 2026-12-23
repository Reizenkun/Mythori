import { createHash } from 'node:crypto';
import {
  constants,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, join, posix } from 'node:path';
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
  STAGE_MARK,
  STAGE_MARK_TEXT,
  STAGE_REPORT,
  STAGED_MIGRATIONS,
  STAGED_PACKAGE,
} from '../tools/layout.ts';
import { peImports } from '../tools/pe-imports.ts';
import { isNewerLinker, vcLibrariesNeeded } from '../tools/vc-need.ts';
import type { ProgramImports, StageReport, StageSources, TreeEntry } from '../types/stage.ts';
import { bundleBackend } from './bundle.ts';
import { fileSha256 } from './node-program.ts';
import { emptyStageFolder, listTree, stageFolderRefusal } from './stage-folder.ts';

/** One file the stage is to hold. */
interface PlannedFile {
  /** From the stage's folder, with forward slashes. */
  path: string;
  bytes: number;
  sha256: string;
  /** The file it is copied from; null for what is written from memory: the bundle and the manifests. */
  source: string | null;
}

/** A program or a library of the PostgreSQL package, by its full path there. */
interface PackageProgram {
  path: string;
  file: ProgramImports;
}

/** A Visual C++ library as it lies in its folder: a file name may have capital letters. */
interface Library {
  name: string;
  file: ProgramImports;
  planned: PlannedFile;
}

/** All the stage is to hold, by path, and the libraries among it. */
interface StagePlan {
  files: Map<string, PlannedFile>;
  libraries: Library[];
}

const JOURNAL = 'meta/_journal.json';
const PROGRAM_FILE = /^native\/.*\.(?:exe|dll)$/i;
const LIBRARY_FILE = /\.dll$/i;
const PROGRAM_FOLDER = posix.dirname(PACKAGE_PROGRAMS.postgres);
const DIFFERENCES_TOLD = 5;

function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function plannedFile(path: string, bytes: Uint8Array, source: string | null): PlannedFile {
  return { path, bytes: bytes.byteLength, sha256: sha256Of(bytes), source };
}

async function plannedCopy(path: string, source: string): Promise<PlannedFile> {
  return plannedFile(path, await readFile(source), source);
}

/** Every folder that leads to one of the paths, each once. */
function foldersOf(paths: Iterable<string>): Set<string> {
  const folders = new Set<string>();
  for (const path of paths) {
    for (let folder = posix.dirname(path); folder !== '.'; folder = posix.dirname(folder)) {
      folders.add(folder);
    }
  }
  return folders;
}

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

function requireFileOrFolder(path: string, entry: { isFile: boolean; isFolder: boolean }): void {
  if (!entry.isFile && !entry.isFolder) {
    throw new Error(`the stage takes files and folders alone, and ${path} is neither`);
  }
}

/**
 * Every file below the folder, its path from there. The installer carries files alone, so a folder
 * with none below it is refused: it would be missing from the installed program without a word.
 */
async function filesBelow(folder: string): Promise<string[]> {
  const tree = await listTree(folder);
  for (const entry of tree) {
    requireFileOrFolder(join(folder, entry.path), entry);
  }
  const files = tree.filter(({ isFile }) => isFile).map(({ path }) => path);
  const holding = foldersOf(files);
  const empty = tree
    .filter(({ path, isFolder }) => isFolder && !holding.has(path))
    .map(({ path }) => join(folder, path));
  if (files.length === 0) {
    empty.unshift(folder);
  }
  const [first] = empty;
  if (first !== undefined) {
    throw new Error(`the stage carries files alone, and the folder ${first} holds none`);
  }
  return files;
}

/** The files the stage takes of the PostgreSQL package, from its folder. */
async function packageFiles(postgresPackage: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of PACKAGE_ENTRIES) {
    const path = join(postgresPackage, entry);
    // The entry itself, a link not followed.
    const stats = await lstat(path);
    const isFolder = stats.isDirectory();
    requireFileOrFolder(path, { isFile: stats.isFile(), isFolder });
    if (isFolder) {
      files.push(...(await filesBelow(path)).map((name) => posix.join(entry, name)));
    } else {
      files.push(entry);
    }
  }
  return files;
}

function importsIn(path: string, bytes: Uint8Array): ProgramImports {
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
      const source = join(vcFolder, name);
      const bytes = await readFile(source);
      const path = posix.join(STAGED_PACKAGE, PROGRAM_FOLDER, name);
      libraries.set(name.toLowerCase(), {
        name,
        file: importsIn(source, bytes),
        planned: plannedFile(path, bytes, source),
      });
    }
  }
  return libraries;
}

// The libraries are staged beside PostgreSQL's programs alone, where Node's would not find them.
function requireNodeAlone(nodeProgram: string, bytes: Uint8Array): void {
  const { names } = vcLibrariesNeeded([importsIn(nodeProgram, bytes)], new Map());
  if (names.length > 0) {
    throw new Error(
      `${nodeProgram} imports ${names.join(', ')}, which the stage has for PostgreSQL only`,
    );
  }
}

async function plannedNode({ program, sha256 }: StageSources['node']): Promise<PlannedFile> {
  const bytes = await readFile(program);
  requireNodeAlone(program, bytes);
  const planned = plannedFile(NODE_PROGRAM, bytes, program);
  if (planned.sha256 !== sha256) {
    throw new Error(
      `${program} has the sha256 ${planned.sha256} in place of ${sha256}, which its sources name`,
    );
  }
  return planned;
}

/** The Visual C++ libraries the programs need, each fit for them. */
async function neededLibraries(
  programs: readonly PackageProgram[],
  vcFolder: string,
): Promise<Library[]> {
  const libraries = await librariesIn(vcFolder);
  const given = new Map([...libraries].map(([key, { file }]) => [key, file]));
  const files = programs.map(({ file }) => file);
  const { names, missing, newestLinker } = vcLibrariesNeeded(files, given);
  if (missing.length > 0) {
    throw new Error(`PostgreSQL needs ${missing.join(', ')}, not found in ${vcFolder}`);
  }
  const carried = programs.find(({ path }) => names.includes(basename(path).toLowerCase()));
  if (carried !== undefined) {
    throw new Error(
      `the PostgreSQL package now carries its own Visual C++ library: ${carried.path}`,
    );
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

/**
 * Reads every source, one file at a time, and says what the stage is to hold. The bundle is not
 * made yet, so it is not among the files.
 */
async function planStage(sources: StageSources): Promise<StagePlan> {
  const { postgresPackage, migrationsFolder, licenceFolder } = sources;
  const files = new Map<string, PlannedFile>();
  const add = (file: PlannedFile): void => {
    files.set(file.path, file);
  };
  add(await plannedNode(sources.node));
  const programs: PackageProgram[] = [];
  for (const name of await packageFiles(postgresPackage)) {
    const path = join(postgresPackage, name);
    const bytes = await readFile(path);
    if (PROGRAM_FILE.test(name)) {
      programs.push({ path, file: importsIn(path, bytes) });
    }
    add(plannedFile(posix.join(STAGED_PACKAGE, name), bytes, path));
  }
  // After the package's own files: a package the program has run from holds manifests already.
  for (const program of Object.values(PACKAGE_PROGRAMS)) {
    const path = posix.join(STAGED_PACKAGE, manifestPath(program));
    add(plannedFile(path, Buffer.from(UTF8_MANIFEST_TEXT), null));
  }
  const libraries = await neededLibraries(programs, sources.vcFolder);
  for (const { planned } of libraries) {
    add(planned);
  }
  for (const name of await filesBelow(migrationsFolder)) {
    add(await plannedCopy(posix.join(STAGED_MIGRATIONS, name), join(migrationsFolder, name)));
  }
  for (const name of LICENCE_TEXTS) {
    add(await plannedCopy(posix.join(LICENCE_FOLDER, name), join(licenceFolder, name)));
  }
  return { files, libraries };
}

async function copyPlanned(stageFolder: string, files: readonly PlannedFile[]): Promise<void> {
  for (const { path, source } of files) {
    if (source !== null) {
      await copyFile(source, join(stageFolder, path), constants.COPYFILE_EXCL);
    }
  }
}

async function writeStage(
  stageFolder: string,
  plan: ReadonlyMap<string, PlannedFile>,
  bundle: Uint8Array,
): Promise<void> {
  // Sorted, a folder comes before those in it.
  for (const folder of [...foldersOf(plan.keys())].sort()) {
    await mkdir(join(stageFolder, folder));
  }
  await writeFile(join(stageFolder, BACKEND_BUNDLE), bundle);
  const files = [...plan.values()];
  const isLicence = ({ path }: PlannedFile): boolean => path.startsWith(`${LICENCE_FOLDER}/`);
  await copyPlanned(
    stageFolder,
    files.filter((file) => !isLicence(file)),
  );
  const inPackage = (path: string): string => join(stageFolder, STAGED_PACKAGE, path);
  await ensureUtf8Manifests({
    initdb: inPackage(PACKAGE_PROGRAMS.initdb),
    postgres: inPackage(PACKAGE_PROGRAMS.postgres),
    pgCtl: inPackage(PACKAGE_PROGRAMS.pgCtl),
  });
  await copyPlanned(stageFolder, files.filter(isLicence));
}

/** How the tree differs from the files and the folders it was to have, by path. */
function treeDifferences(
  tree: readonly TreeEntry[],
  files: ReadonlyMap<string, PlannedFile>,
  folders: ReadonlySet<string>,
): Map<string, string> {
  const entries = new Map(tree.map((entry) => [entry.path, entry]));
  const differences = new Map<string, string>();
  for (const { path, bytes } of files.values()) {
    const entry = entries.get(path);
    if (entry === undefined) {
      differences.set(path, 'is missing');
    } else if (!entry.isFile) {
      differences.set(path, 'is not a file');
    } else if (entry.bytes !== bytes) {
      differences.set(path, `has ${entry.bytes} bytes in place of ${bytes}`);
    }
  }
  for (const path of folders) {
    const entry = entries.get(path);
    if (entry === undefined) {
      differences.set(path, 'is missing');
    } else if (!entry.isFolder) {
      differences.set(path, 'is not a folder');
    }
  }
  for (const path of entries.keys()) {
    if (!files.has(path) && !folders.has(path)) {
      differences.set(path, 'was not meant to be there');
    }
  }
  return differences;
}

/** How the bytes of the files differ from those they were to have, by path. */
async function contentDifferences(
  stageFolder: string,
  files: ReadonlyMap<string, PlannedFile>,
): Promise<Map<string, string>> {
  const differences = new Map<string, string>();
  for (const { path, sha256 } of files.values()) {
    const actual = await fileSha256(join(stageFolder, path));
    if (actual !== sha256) {
      differences.set(path, `has the sha256 ${actual} in place of ${sha256}`);
    }
  }
  return differences;
}

function requireNone(differences: ReadonlyMap<string, string>): void {
  if (differences.size > 0) {
    const told = [...differences.keys()]
      .sort()
      .slice(0, DIFFERENCES_TOLD)
      .map((path) => `${path} ${differences.get(path)}`);
    throw new Error(
      `the stage is not what it was to hold, in ${differences.size}: ${told.join('; ')}`,
    );
  }
}

/** The running backend repairs a manifest it finds otherwise, and would write into the program's folder. */
function requireManifestTimes(tree: readonly TreeEntry[]): void {
  const times = new Map(tree.map(({ path, mtimeNs }) => [path, mtimeNs]));
  for (const program of Object.values(PACKAGE_PROGRAMS)) {
    const path = posix.join(STAGED_PACKAGE, program);
    const programTime = times.get(path);
    const manifestTime = times.get(manifestPath(path));
    const isOlder =
      programTime === undefined || manifestTime === undefined || programTime < manifestTime;
    if (isOlder) {
      throw new Error(`the staged ${path} is older than its manifest`);
    }
  }
}

/** Reads the whole stage back: it holds what the plan names and its mark, and nothing else. */
async function requireStaged(
  stageFolder: string,
  plan: ReadonlyMap<string, PlannedFile>,
): Promise<void> {
  const tree = await listTree(stageFolder);
  const files = new Map(plan);
  files.set(STAGE_MARK, plannedFile(STAGE_MARK, Buffer.from(STAGE_MARK_TEXT), null));
  requireNone(treeDifferences(tree, files, foldersOf(plan.keys())));
  requireNone(await contentDifferences(stageFolder, files));
  requireManifestTimes(tree);
}

/**
 * Puts the program's files together in the stage folder, for an installer to carry. Every source
 * is read and checked before the first write, so a refusal leaves an earlier stage as it was.
 * After it the folder is emptied; a build that fails from there on leaves it without its
 * stage.json.
 */
export async function buildStage(
  givenSources: StageSources,
  stageFolder: string,
): Promise<StageReport> {
  // Copied before the first wait: the caller's object may change while the stage is built.
  const sources = structuredClone(givenSources);
  const refusal = await stageFolderRefusal(stageFolder);
  if (refusal !== null) {
    throw new Error(refusal);
  }
  await requireSources(sources);
  const { files: plan, libraries } = await planStage(sources);
  const bundle = await bundleBackend(sources.backendEntry, sources.repositoryRoot);
  plan.set(BACKEND_BUNDLE, plannedFile(BACKEND_BUNDLE, bundle, null));

  await emptyStageFolder(stageFolder);
  await writeStage(stageFolder, plan, bundle);
  await requireStaged(stageFolder, plan);
  const files = [...plan.values()]
    .map(({ path, bytes }) => ({ path, bytes }))
    .sort((left, right) => (left.path < right.path ? -1 : 1));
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
