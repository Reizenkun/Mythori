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
