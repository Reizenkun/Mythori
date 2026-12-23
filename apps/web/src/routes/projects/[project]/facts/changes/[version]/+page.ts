import type { PageLoad } from './$types';
import { windowStart } from './tools/lines-window.ts';

/** The page's address names the correction, its project and where its shown lines begin. */
export const load: PageLoad = ({ params, url }) => ({
  projectId: params.project,
  version: params.version,
  from: windowStart(url.searchParams.get('from')),
});
