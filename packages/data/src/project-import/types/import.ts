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
      /** The digest of the bundle given, whichever the project was imported from. */
      digest: string;
    }
  | { kind: 'refused'; issues: BundleIssue[] };

/** How many facts a project has, and in how many of each kind a human set something. */
export interface FactsCounts {
  characters: number;
  terms: number;
  addresses: number;
  humanCharacters: number;
  humanTerms: number;
  humanAddresses: number;
}

/**
 * Why no facts were written:
 * - `bundle`: the bundle's form is wrong, or a key stands in one of its lists twice;
 * - `lines_not_imported`: the workspace has no project whose lines were imported under the mark;
 * - `language_not_in_project`: the project is not translated into the language of the bundle;
 * - `facts_exist`: the project has facts that no import brought;
 * - `facts_refused`: the facts do not hold together, or hold what the project does not keep.
 */
export type FactsRefusal =
  | 'bundle'
  | 'lines_not_imported'
  | 'language_not_in_project'
  | 'facts_exist'
  | 'facts_refused';

/**
 * What became of a bundle of facts to import. `already_imported`: the project has its facts from
 * the same bundle, and `already_differs`: it has them from another one; both leave them as they
 * are, a human's later changes among them, and the counts are of the facts as they stand now.
 * Nothing is written with a refusal either, and its issues always say what stands in the way.
 */
export type FactsImport =
  | {
      kind: 'imported' | 'already_imported' | 'already_differs';
      projectId: string;
      counts: FactsCounts;
    }
  | { kind: 'refused'; reason: FactsRefusal; issues: BundleIssue[] };
