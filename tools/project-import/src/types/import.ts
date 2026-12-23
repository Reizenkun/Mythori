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
  | {
      kind: 'import';
      file: string;
      projectIds: string[];
      folder: TargetFolder;
      /** The file with the rules of the places of the one project; null when none is given. */
      rulesFile: string | null;
    };

/** One thing counted on both sides. */
export interface NumberRow {
  /** The part of the project it is of: each part is kept or not by its own numbers. */
  part: 'lines' | 'facts';
  what: string;
  inFile: number;
  inDatabase: number;
  /** What the import leaves out or adds by its own rules, so that the two numbers differ. */
  told: { by: number; why: string }[];
}

/**
 * What became of the characters, the terms and the forms of address of a project whose lines stand
 * in the database. The words are those of the lines below. `failed`: the writing ended with an
 * error, a stop of the tool among them, and left nothing of them.
 */
export type FactsWritten =
  | { kind: 'imported' | 'already_imported' | 'already_differs' | 'not_kept' }
  | { kind: 'refused'; issues: BundleIssue[] }
  | { kind: 'failed'; reason: string };

/**
 * What became of a project read, by its lines, and then of its facts. `already_differs`: they were
 * imported before from other contents of the file. `not_kept`: their numbers are not the file's,
 * so nothing of them was left in the database. The facts are written only where the lines stand.
 */
export type ProjectWritten =
  | {
      kind: 'imported' | 'already_imported' | 'already_differs';
      /** The project's id in the database. */
      projectId: string;
      /** Those of the facts are among them unless the facts were refused or failed. */
      rows: NumberRow[];
      /** What was read of the file, each part by its digest. */
      digests: { lines: string; facts: string };
      facts: FactsWritten;
    }
  | { kind: 'not_kept'; rows: NumberRow[] }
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
  /**
   * 1 when a part of a project or its rules were refused or not kept, or the tool failed; 2 for a
   * wrong argument. A part that was imported before is no failure, whatever stands in the file or
   * in it by now.
   */
  exitCode: 0 | 1 | 2;
  /** False when a thread that reads the file still runs: the process cannot end by itself then. */
  readerEnded: boolean;
}
