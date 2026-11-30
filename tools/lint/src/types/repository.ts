export interface Repository {
  /** Every file under apps/, packages/ and tools/, relative to the repository root, with '/'. */
  readonly paths: readonly string[];
  read(path: string): string;
}

export interface Violation {
  /** The file or folder that breaks the rule. */
  path: string;
  line?: number;
  message: string;
}
