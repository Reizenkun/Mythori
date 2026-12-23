import type { ChangedBy } from '@mythori/shared/types/projects.ts';

/** How an entry of the history came to be, which the numbers of the report are made of. */
export type Making =
  | 'model'
  | 'human'
  /** A proposal a human accepted. */
  | 'proposal'
  /** Lines a human joined into one. */
  | 'join'
  /** Any other change a human asked for. */
  | 'word'
  /** An instruction the run gave itself. */
  | 'run'
  /** The assistant's edit undone: who made the text is another entry's to say. */
  | 'undo'
  /** A text put back as a model's, and no earlier entry shows that a model wrote it. */
  | 'doubt';

export interface VersionSource {
  changedBy: ChangedBy;
  modelId: string | null;
  reason: string | null;
  making: Making;
}
