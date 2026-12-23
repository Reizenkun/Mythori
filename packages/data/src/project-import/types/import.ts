import type { ProjectCounts } from '../../lines/index.ts';

/** Whose project an import makes. */
export interface ImportTarget {
  workspaceId: string;
  /** The importing user: every change a human made or asked for is credited to this one. */
  userId: string;
}

/** What is wrong with a bundle, and where: no text of the project is in either. */
export interface BundleIssue {
  /** As `lines.12.sceneKey`. */
  path: string;
  message: string;
}

/**
 * What became of a bundle to import. `already_imported`: the workspace has the project from the
 * same bundle, and `already_differs`: it has it from another one; both leave it as it is, and the
 * counts are of the project as it stands now. Nothing is written with a refusal either.
 */
export type LinesImport =
  | {
      kind: 'imported' | 'already_imported' | 'already_differs';
      projectId: string;
      counts: ProjectCounts;
    }
  | { kind: 'refused'; issues: BundleIssue[] };
