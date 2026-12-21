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
