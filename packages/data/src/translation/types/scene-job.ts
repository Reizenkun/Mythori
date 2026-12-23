import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import type { Database } from '../../database/index.ts';
import type { EventHub } from '../../events/index.ts';
import type { ModelCalls } from '../../model-calls/index.ts';

/** How far the job of a scene came: what its checkpoint holds and a page shows. */
export type SceneProgress = NonNullable<SceneJob['progress']>;

/** What the kind of job that translates a scene works with. */
export interface SceneJobTools {
  db: Database;
  calls: ModelCalls;
  /** Where the pages of the scene are told that its lines changed. */
  hub: Pick<EventHub, 'transient'>;
  /**
   * Told of lines that were written and of which no page was told, and of an error that ended an
   * attempt. Returns at once and never throws.
   */
  onFault: (fault: { message: string }) => void;
}
