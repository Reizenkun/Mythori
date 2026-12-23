<script lang="ts">
  import { PROJECT_NOT_FOUND } from '@mythori/shared/contract/projects-api.ts';
  import type { SceneRow } from '@mythori/shared/types/project/projects-api.ts';
  import { untrack } from 'svelte';
  import { t } from 'yapyak';
  import PageLinks from '../../../lib/components/page-links.svelte';
  import ReadingFailure from '../../../lib/components/reading-failure.svelte';
  import { handOverFocus, PAGE_HEAD } from '../../../lib/tools/focus/index.ts';
  import { createReading } from '../../../lib/tools/reading/index.ts';
  import type { PageProps } from './$types';
  import { readScenes } from './tools/read-scenes.ts';

  let { data }: PageProps = $props();

  // One project's page can turn into another's without leaving the window: each project has a
  // reading of its own.
  const list = $derived.by(() => {
    const { projectId } = data;
    return createReading((signal) => readScenes(projectId, signal));
  });
  const shown = $derived(list.state);
  const isUnknown = $derived(
    shown.step === 'failed' &&
      shown.trouble.status === 'refused' &&
      shown.trouble.refusal.code === PROJECT_NOT_FOUND,
  );

  // A good reading takes "Try again" off the page.
  handOverFocus(() => void list.state);

  $effect(() => {
    const opened = list;
    untrack(() => void opened.load());
    return () => opened.stop();
  });

  // A blank title would leave the link without words.
  function nameOf({ title, key }: SceneRow): string {
    return title === null || title.trim() === '' ? key : title;
  }
</script>

<svelte:head><title>{t('Scenes in Mythori')}</title></svelte:head>

<main data-focus-to={PAGE_HEAD}>
  <PageLinks current="projects" />
  <p><a href="/projects">{t('Back to projects')}</a></p>
  <h1 id={PAGE_HEAD} tabindex="-1">{t('Scenes')}</h1>
  <!-- One region for the page's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status" data-probe="scenes-status">
    {#if list.isOut}
      <p>{t('Reading the scenes')}</p>
    {/if}
  </div>
  {#if shown.step === 'failed'}
    <ReadingFailure
      words={isUnknown ? t('This project is not in the database') : t('The scenes did not load')}
      trouble={isUnknown ? null : shown.trouble}
      isOut={list.isOut}
      onretry={() => void list.load()}
    />
  {:else if shown.step === 'shown'}
    {@const { project, scenes } = shown.value}
    <p data-probe="project-name">{project.name}</p>
    <p><a href="/projects/{project.id}/facts">{t('Facts')}</a></p>
    {#if scenes.length === 0}
      <p>{t('This project has no scenes')}</p>
    {:else}
      <ul>
        {#each scenes as scene (scene.id)}
          <li data-probe="scene">
            <a href="/projects/{project.id}/scenes/{scene.id}">{nameOf(scene)}</a>
            <p>
              {t('{translated} of {lines} lines translated', {
                translated: scene.translated,
                lines: scene.lines,
              })}
            </p>
            <p>{t('Changed by a human or on his word: {count}', { count: scene.notByModel })}</p>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</main>
