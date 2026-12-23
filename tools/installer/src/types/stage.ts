/** What a program file says about itself, as far as the stage asks. */
export interface ProgramImports {
  /** The version of the linker that made the file: major, minor. */
  linker: readonly [number, number];
  /** The libraries the file names, in lower case, delay-loaded ones included, each once. */
  imports: readonly string[];
}

/** A folder of Visual C++ libraries, with the version its path names. */
export interface CrtFolder {
  folder: string;
  version: readonly number[];
}

/** The Visual C++ libraries a set of files needs. */
export interface VcNeed {
  /** Every needed library, in lower case, sorted. */
  names: string[];
  /** Those needed that are not among the libraries given, sorted. */
  missing: string[];
  /** The newest linker among the files that import such a library, or null when none does. */
  newestLinker: readonly [number, number] | null;
}

/** One release of Node: its version as Node says it, and the sha256 of its node.exe. */
export interface NodePin {
  version: string;
  sha256: string;
}

/** Where on the builder's machine the parts of the stage come from, each a full path. */
export interface StageSources {
  /** The folder the bundler works in: the bundle names its sources as seen from it. */
  repositoryRoot: string;
  node: NodePin & { program: string };
  /** The file the backend starts from. */
  backendEntry: string;
  migrationsFolder: string;
  /** The folder of the package with PostgreSQL's programs, which holds its package.json. */
  postgresPackage: string;
  licenceFolder: string;
  /** The folder of the Visual C++ libraries. */
  vcFolder: string;
}

export interface StagedFile {
  /** From the stage's folder, with forward slashes. */
  path: string;
  bytes: number;
}

/** What a finished stage holds; its stage.json is this. */
export interface StageReport {
  node: NodePin;
  /** The folder the libraries were taken from, and their names as staged. */
  vcLibraries: { folder: string; names: string[] };
  /** Every file the installer is to carry. */
  files: StagedFile[];
  totalBytes: number;
}

/** One file or folder below a folder. */
export interface TreeEntry {
  /** From the listed folder, with forward slashes. */
  path: string;
  isFolder: boolean;
  /** False for a folder, and for what is neither, such as a link. */
  isFile: boolean;
  /** 0 for a folder. */
  bytes: number;
  mtimeNs: bigint;
}
