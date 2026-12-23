import type { PageLoad } from './$types';

/** The page's address names the project. */
export const load: PageLoad = ({ params }) => ({ projectId: params.project });
