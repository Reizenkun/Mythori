/** What SvelteKit gives the page of a project; a change of it reaches the page that is mounted. */
export function pageProps(projectId: string) {
  const props = $state({ params: { project: projectId }, data: { projectId } });
  return props;
}
