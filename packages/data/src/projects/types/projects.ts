import type { ProjectKind } from '@mythori/shared/types/projects.ts';
import type { Database } from '../../database/index.ts';

/** What the routes of a workspace's projects work with, and the user who asks. */
export interface ProjectsAccess {
  db: Database;
  workspaceId: string;
  userId: string;
}

/** A project to make. A language is given in any spelling of its tag, and kept in the canonical one. */
export interface NewProject {
  workspaceId: string;
  createdBy: string;
  name: string;
  kind: ProjectKind;
  sourceLanguage: string;
  /** The language the facts' notes are written in. */
  notesLanguage: string;
  targetLanguages: string[];
}

/** What an import gives the project it makes: the id it has worked out, and the mark to find it by. */
export interface ProjectOrigin {
  id: string;
  importMark: string;
}

/** A language to add to a project, given in any spelling of its tag. */
export interface NewLanguage {
  workspaceId: string;
  projectId: string;
  language: string;
  addedBy: string;
}

/** A project as a list of them tells it. */
export interface ProjectSummary {
  id: string;
  name: string;
  kind: ProjectKind;
  sourceLanguage: string;
  /** In the order they were added; those added together, by their tag. */
  targetLanguages: string[];
  createdAt: Date;
}

/** A project read by itself. */
export interface ProjectView extends ProjectSummary {
  notesLanguage: string;
  /** Null only for a project that was not made by this part, which writes a first version. */
  currentSourceVersionId: string | null;
  /** The version of its facts; 0 while it has never had any. */
  factsVersion: number;
}

/** Why a project is not made as asked. */
export type ProjectRefusal =
  | 'no_target_language'
  | 'target_is_source'
  | 'language_repeated'
  | 'game_has_one_language';

/** What became of a project to make: the project as it stands, or why nothing was written. */
export type ProjectCreated =
  | { kind: 'created'; project: ProjectView }
  | { kind: 'refused'; reason: ProjectRefusal };

/**
 * What became of a language to add; nothing is written with a refusal. A project of another
 * workspace is not found, as one that is not there.
 */
export type LanguageAdded =
  | { kind: 'added' }
  | {
      kind: 'refused';
      reason: 'not_found' | 'already_there' | 'is_source' | 'game_has_one_language';
    };
