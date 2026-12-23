/** The language of a project whose names are replaced, and the workspace the project is of. */
export interface NamesTarget {
  workspaceId: string;
  projectId: string;
  /** In the canonical form of its tag, as the project keeps it. */
  language: string;
}

/**
 * What became of names to put in the place of a project's; nothing is written with a refusal. A
 * project of another workspace is not found, as one that is not there.
 */
export type NamesReplaced =
  | { kind: 'replaced'; count: number }
  | { kind: 'refused'; reason: 'not_found' | 'language_not_in_project' }
  | {
      kind: 'refused';
      reason: 'names_refused';
      /** The place of each fault, as `3.source`, and what is wrong there. */
      issues: { path: string; message: string }[];
    };
