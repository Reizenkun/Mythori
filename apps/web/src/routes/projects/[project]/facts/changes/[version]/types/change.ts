import type { ChangeLine } from '@mythori/shared/types/project/facts-api.ts';

/** A correction as the page's address names it. */
export interface ChangePlace {
  projectId: string;
  version: string;
}

/** Lines of one scene that follow each other. */
export interface SceneLines {
  /** Null for lines of a project whose files have no scenes. */
  sceneId: string | null;
  /** The scene's name: its key when it has no title, or a blank one. */
  name: string;
  lines: ChangeLine[];
}
