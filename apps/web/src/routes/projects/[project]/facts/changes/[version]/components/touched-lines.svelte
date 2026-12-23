<script lang="ts">
  import type { ChangeLinesAnswer } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';
  import { LINES_SHOWN } from '../tools/lines-window.ts';
  import { linesByScene } from '../tools/scene-lines.ts';
  import type { ChangePlace } from '../types/change.ts';
  import TouchedLine from './touched-line.svelte';

  interface Props {
    change: ChangePlace;
    answer: ChangeLinesAnswer;
    /** The place of the first line shown. */
    from: number;
    /** How many lines the correction touches. */
    total: number;
    sourceLanguage: string;
  }

  let { change, answer, from, total, sourceLanguage }: Props = $props();

  const end = $derived(from + answer.lines.length);

  function windowAt(place: number): string {
    return `/projects/${change.projectId}/facts/changes/${change.version}?from=${place}`;
  }
</script>

{#snippet pager()}
  {#if total > LINES_SHOWN}
    <div data-probe="pager">
      {#if answer.lines.length > 0}
        <p>{t('Lines {from} to {to} of {total}', { from: from + 1, to: end, total })}</p>
      {/if}
      {#if from > 0}
        <a href={windowAt(from - LINES_SHOWN)}>{t('Previous lines')}</a>
      {/if}
      {#if from + LINES_SHOWN < total}
        <a href={windowAt(from + LINES_SHOWN)}>{t('Next lines')}</a>
      {/if}
    </div>
  {/if}
{/snippet}

{@render pager()}
{#each linesByScene(answer.lines) as scene (scene.sceneId)}
  <h2 data-probe="scene">
    {#if scene.sceneId === null}
      {t('Lines without a scene')}
    {:else}
      <a href="/projects/{change.projectId}/scenes/{scene.sceneId}">{scene.name}</a>
    {/if}
  </h2>
  <ol>
    {#each scene.lines as line (line.lineId)}
      <TouchedLine {line} {sourceLanguage} language={answer.language} />
    {/each}
  </ol>
{/each}
{@render pager()}
