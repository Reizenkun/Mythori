import type { PageLoad } from './$types';

/** The page's address names the scene and its project. */
export const load: PageLoad = ({ params }) => ({
  projectId: params.project,
  sceneId: params.scene,
});
