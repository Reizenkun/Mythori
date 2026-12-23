import type { DatabaseSync } from 'node:sqlite';

/** Why the bytes of the file were not taken. */
export type HeldRefusal =
  /** Another program has the file open. */
  | 'held_open'
  /** A rollback journal lies beside the file: its last write did not end. */
  | 'needs_recovery'
  /** The write-ahead journal beside the file holds changes the file does not have yet. */
  | 'journal_not_empty'
  /** Nothing here can vouch that the file is whole and is not being written. */
  | 'cannot_know'
  | 'no_file'
  /**
   * The file is empty, or does not begin as an SQLite database does. Whether the database is one of
   * the program's earlier generation is for whoever opens it to say, by the same reason.
   */
  | 'not_this_format'
  | 'too_large'
  | 'read_failed'
  /** The reading was stopped, or its time limit ran out. */
  | 'read_not_finished';

/**
 * Every byte of the file, read while no other program could open it, and the file's full path
 * with links followed; or why there are none, with a sentence a person can act on.
 */
export type HeldBytes =
  | { kind: 'read'; bytes: Uint8Array<ArrayBuffer>; place: string }
  | { kind: 'refused'; reason: HeldRefusal; detail: string };

/** The file as a database in memory, which the caller closes, or why it was not opened. */
export type EarlierOpen =
  | { kind: 'opened'; database: DatabaseSync }
  | { kind: 'refused'; reason: 'not_this_format' | 'cannot_know' | 'read_failed'; detail: string };

// The rows below are as the file stores them: a flag is 0 or 1, a time is milliseconds since
// 1970, a list or an object is its JSON text. Nothing in them is checked or converted.

export interface EarlierProject {
  id: string;
  name: string;
  sourceLang: string;
  targetLang: string;
  createdAt: number;
  /** The key of the scene the game starts at, when the settings name one: a text is expected. */
  graphEntry: unknown;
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
  /** `approved` or `locked` by a person, or `none`. */
  review: string;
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

export interface EarlierCharacter {
  /** SQLite's own number of the row. */
  rowNumber: number;
  /** The name the lines have as their speaker. */
  id: string;
  /** A JSON list of the names the game shows. */
  aliases: string;
  nameTarget: string | null;
  /** `m`, `f` or `other`; null when it is not known, or a person said that the game never shows it. */
  gender: string | null;
  /** A JSON object: a person's texts for the translator, and a model's under `described`. */
  profile: string;
  /** A JSON list of the fields that are a person's word, and no analysis changes. */
  lockedFields: string;
}

export interface EarlierTerm {
  id: number;
  source: string;
  target: string;
  /** A JSON list of the forms a person said not to write. */
  forbidden: string;
  note: string | null;
  /** Set for a term a person wrote or changed. */
  locked: number;
  /** What the term names, in the model's word for it; null for one nobody said it of. */
  kind: string | null;
}

/** The form of address a voice keeps. */
export interface EarlierAddress {
  /** A character's id, or `kind:` and the kind of the lines nobody says. */
  speaker: string;
  /** The one spoken to, when the form is for them alone; empty for a form for everyone. */
  toward: string;
  form: string;
  /** `user`, `model`, or `translation` for a form taken from lines translated before. */
  origin: string;
  /** The line of the game a model chose it by. */
  quote: string | null;
}

/** What the file holds of one project's lines, names and forms of address. */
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
  /** By their ids. */
  characters: EarlierCharacter[];
  /** In the order they were written. */
  glossary: EarlierTerm[];
  /** By their speakers, then by whom they are towards. */
  addresses: EarlierAddress[];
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
  /** Lines whose text was joined into another line's. */
  mergedLines: number;
  /** Joins of lines in any state, the undone ones too. */
  mergeGroups: number;
  /** Windows whose width was measured in the game. */
  measuredWindows: number;
  /** One when the settings hold a style guide for the translator, none when they do not. */
  styleGuides: number;
  /**
   * Lines whose translation is marked as out of date for another reason than a changed original:
   * that one is told of the line's newest version.
   */
  linesOutOfDate: number;
  /** Lines left for a human to look at. */
  linesNeedingAttention: number;
}

/** How many lines have a newest entry of this origin, with a job named in it or without. */
export interface EarlierLastChange {
  origin: string;
  hasJob: number;
  lines: number;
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
  /** Windows described by the adapter in use. */
  windows: number;
  characters: number;
  /** Terms of the glossary. */
  terms: number;
  /** Who addresses whom in which form, those a human set among them. */
  addressForms: number;
  addressFormsByHuman: number;
  lastChangeByOrigin: EarlierLastChange[];
  notCarried: EarlierNotCarried;
}
