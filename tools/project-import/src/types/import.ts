import type { BundleIssue } from '@mythori/data/project-import/index.ts';

/** The folder whose database the projects are written into. */
export interface TargetFolder {
  /** `new`: the tool makes the folder and a database in it. */
  kind: 'existing' | 'new';
  path: string;
}

/** What the tool is asked for, its paths whole. */
export type ToolRequest =
  | { kind: 'list'; file: string }
  | { kind: 'import'; file: string; projectIds: string[]; folder: TargetFolder };

/** One thing counted on both sides. */
export interface NumberRow {
  what: string;
  inFile: number;
  inDatabase: number;
  /** What the import leaves out or adds by its own rules, so that the two numbers differ. */
  told: { by: number; why: string }[];
}

/**
 * What became of a project read. `already_differs`: it was imported before from other contents of
 * the file. `not_kept`: its numbers are not the file's, so nothing of it was left in the database.
 */
export type ProjectWritten =
  | { kind: 'imported' | 'already_imported' | 'already_differs' | 'not_kept'; rows: NumberRow[] }
  | { kind: 'refused'; issues: BundleIssue[] };

/** What the tool works with besides its arguments. */
export interface ToolSurroundings {
  /** The folder a relative path begins at. */
  baseFolder: string;
  /** Fires when the user stops the tool. */
  signal: AbortSignal;
  /** Takes one text, which may hold several lines. */
  print: (text: string) => void;
  /** The same for what went wrong. */
  printFault: (text: string) => void;
}

export interface ToolEnd {
  /** 1 when a project was not imported or its numbers differ, 2 for a wrong argument. */
  exitCode: 0 | 1 | 2;
  /** False when a thread that reads the file still runs: the process cannot end by itself then. */
  readerEnded: boolean;
}
