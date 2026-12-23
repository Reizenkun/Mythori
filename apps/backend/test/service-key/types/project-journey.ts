import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
import type { EchoRequest } from './echo-service.ts';

/** The project the journey made, with its one scene. */
export interface AskedProject {
  projectId: string;
  sceneId: string;
  /** The language it is translated into. */
  language: string;
}

/** What the translation of the scene left. */
export interface SceneTraces {
  /** The scene's job as its route tells it. */
  job: SceneJob | null;
  /** What came to the echo service meanwhile. */
  requests: EchoRequest[];
}
