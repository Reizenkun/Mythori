/** Why the file was not copied, or its copy was not kept. */
export type HeldCopyRefusal =
  /** Another program has the file open. */
  | 'held_open'
  /** A rollback journal lies beside the file: its last write did not end. */
  | 'needs_recovery'
  /** The write-ahead journal beside the file holds changes the file does not have yet. */
  | 'journal_not_empty'
  /** Nothing here can vouch that the file is whole and is not being written. */
  | 'cannot_know'
  | 'no_file'
  /** The file is no database, or not one of the program's earlier generation. */
  | 'not_this_format'
  | 'copy_failed'
  /** The copy was stopped, or its time limit ran out. */
  | 'copy_not_finished';

/**
 * A copy of the file, made while no other program could open the file, in a folder of its own;
 * or why there is none, with a sentence a person can act on. `remove` takes the copy and its
 * folder away and rejects when they stay; it may be called again.
 */
export type HeldCopy =
  | { kind: 'copied'; path: string; remove: () => Promise<void> }
  | { kind: 'refused'; reason: HeldCopyRefusal; detail: string };

// The rows below are as the file stores them: a flag is 0 or 1, a time is milliseconds since
// 1970, a list or an object is its JSON text. Nothing in them is checked or converted.

export interface EarlierProject {
  id: string;
  name: string;
  sourceLang: string;
  targetLang: string;
  createdAt: number;
}

export interface EarlierScene {
  id: string;
  key: string;
  file: string | null;
  title: string | null;
  /** The name a model gave a scene without a title. */
  generatedTitle: string | null;
  ord: number;
}

export interface EarlierEdge {
  id: number;
  fromKey: string;
  toKey: string;
  kind: string;
  confidence: string;
  viaLineUid: string | null;
  condition: string | null;
  source: string;
  confirmed: number;
}

export interface EarlierLine {
  uid: string;
  sceneId: string;
  ord: number;
  locator: string;
  kind: string;
  speakerId: string | null;
  speakerDisplay: string | null;
  voice: string | null;
  label: string | null;
  cmdSig: string;
  source: string;
  /** A JSON list of texts. */
  tokens: string;
  mergeableWithNext: number;
  barrierAfter: string | null;
  canBlank: number;
  maxBytes: number | null;
  translation: string | null;
  /** `skipped` for a line closed as a key. */
  phase: string;
  /** A JSON list of the marks that say why the translation is out of date. */
  stale: string;
}

/** One entry of a line's history. */
export interface EarlierRevision {
  id: number;
  lineUid: string;
  text: string;
  origin: string;
  jobId: number | null;
  attemptId: string | null;
  reason: string | null;
  createdAt: number;
}

export interface EarlierJob {
  id: number;
  /** A JSON object of texts. */
  basis: string | null;
}

export interface EarlierAttempt {
  attemptId: string;
  model: string | null;
}

/** What the file holds of one project's lines. */
export interface EarlierRows {
  /** Null when the file holds no project of this id; every list is empty then. */
  project: EarlierProject | null;
  /**
   * The JSON text of the adapter in use, which describes the game's windows; null when the
   * project uses none, or the file no longer holds it.
   */
  adapterManifest: string | null;
  /** In the order of the game. */
  scenes: EarlierScene[];
  /** In the order they were written. */
  edges: EarlierEdge[];
  /** By scene id, then in the scene's order. */
  lines: EarlierLine[];
  /** In the order they were written, which their times do not always tell. */
  revisions: EarlierRevision[];
  /** The jobs the history names that the file still holds. */
  jobs: EarlierJob[];
  /** The attempts the history names that the file still holds. */
  attempts: EarlierAttempt[];
}

/** What the file holds of a project and the import leaves there. */
export interface EarlierNotCarried {
  jobs: number;
  /** Proposals nobody accepted. */
  proposals: number;
  runEvents: number;
  /** Which model does which step, for this project and for all of them. */
  stepSettings: number;
  /** Lines with a text laid out for the build. */
  builtLines: number;
  sceneRoutes: number;
  memoryEntries: number;
}

/** The numbers of one project, each counted in the file by a query of its own. */
export interface EarlierCounts {
  scenes: number;
  edges: number;
  /** Different speakers named by the lines. */
  speakers: number;
  lines: number;
  /** Lines closed as keys. */
  skippedLines: number;
  /** Lines with a translation. */
  translations: number;
  /** Entries of the lines' history. */
  versions: number;
  notCarried: EarlierNotCarried;
}
