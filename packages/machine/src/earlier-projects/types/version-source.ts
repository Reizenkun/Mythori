import type { ChangedBy } from '@mythori/shared/types/projects.ts';

/** How an entry of the history came to be, which the numbers of the report are made of. */
export type Making =
  | 'model'
  | 'human'
  /** A proposal a human accepted. */
  | 'proposal'
  /** Any other change a human asked for, a join of lines among them. */
  | 'word'
  /** An instruction the run gave itself. */
  | 'run'
  /** The assistant's edit undone: who made the text is another entry's to say. */
  | 'undo';

export interface VersionSource {
  changedBy: ChangedBy;
  modelId: string | null;
  reason: string | null;
  making: Making;
}
