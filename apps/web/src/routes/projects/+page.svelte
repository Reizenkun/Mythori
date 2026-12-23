<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from 'yapyak';
  import PageLinks from '../../lib/components/page-links.svelte';
  import ReadingFailure from '../../lib/components/reading-failure.svelte';
  import { handOverFocus, PAGE_HEAD } from '../../lib/tools/focus/index.ts';
  import { languageName, languageNames } from '../../lib/tools/languages/index.ts';
  import { createReading } from '../../lib/tools/reading/index.ts';
  import { readProjects } from './tools/read-projects.ts';

  const list = createReading(readProjects);
  const shown = $derived(list.state);

  // A good reading takes "Try again" off the page.
  handOverFocus(() => void list.state);

  onMount(() => {
    void list.load();
    return () => list.stop();
  });
</script>

<svelte:head><title>{t('Projects in Mythori')}</title></svelte:head>

<main data-focus-to={PAGE_HEAD}>
  <PageLinks current="projects" />
  <h1 id={PAGE_HEAD} tabindex="-1">{t('Projects')}</h1>
  <!-- One region for the page's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status" data-probe="projects-status">
    {#if list.isOut}
      <p>{t('Reading the projects')}</p>
    {/if}
  </div>
  {#if shown.step === 'failed'}
    <ReadingFailure
      words={t('The projects did not load')}
      trouble={shown.trouble}
      isOut={list.isOut}
      onretry={() => void list.load()}
    />
  {:else if shown.step === 'shown' && shown.value.projects.length === 0}
    <p>{t('No projects yet')}</p>
    <p>{t('A project is brought in with the import tool while Mythori is closed.')}</p>
  {:else if shown.step === 'shown'}
    <ul>
      {#each shown.value.projects as project (project.id)}
        <li data-probe="project">
          <a href="/projects/{project.id}">{project.name}</a>
          <p>
            {t('{source} into {target}', {
              source: languageName(project.sourceLanguage),
              target: languageNames(project.targetLanguages),
            })}
          </p>
        </li>
      {/each}
    </ul>
  {/if}
</main>
