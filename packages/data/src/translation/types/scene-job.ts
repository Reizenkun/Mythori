import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import type { Database } from '../../database/index.ts';
import type { EventHub } from '../../events/index.ts';
import type { ModelCalls } from '../../model-calls/index.ts';
import type { Queue } from '../../queue/index.ts';
import type { RunControl } from '../../runs/index.ts';

/** How far the job of a scene came: what its checkpoint holds and a page shows. */
export type SceneProgress = NonNullable<SceneJob['progress']>;

/** Why no line of a request was written: its count in the progress. */
export type MissedReason = 'refused' | 'cutOff' | 'unreadable';

/** Why the write itself left a line unwritten: its count in the progress. */
export type UnwrittenReason = 'outdated' | 'sourceLeft' | 'requestMark';

/** What the kind of job that translates a scene works with. */
export interface SceneJobTools {
  db: Database;
  calls: ModelCalls;
  /** Where the pages of the scene are told that its lines changed. */
  hub: Pick<EventHub, 'transient'>;
  /**
   * Told of lines that were written and of which not every page was told, and of an error that
   * ended an attempt. Returns at once and never throws.
   */
  onFault: (fault: { message: string }) => void;
}

/** What the routes of a scene's translation serve a request from. */
export interface TranslationAccess {
  db: Database;
  queue: Queue;
  control: RunControl;
  workspaceId: string;
  /** The user who asks: the one a run is started by. */
  userId: string;
}
