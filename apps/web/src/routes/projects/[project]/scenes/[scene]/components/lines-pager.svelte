<script lang="ts">
  import { tick } from 'svelte';
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../../../../lib/tools/failure-text/index.ts';
  import type { Trouble } from '../../../../../../lib/types/trouble.ts';
  import { LINES_SHOWN } from '../tools/scene.svelte.ts';
  import { lineRowId } from '../tools/scene-text.ts';
  import type { Scene } from '../types/scene.ts';

  interface Props {
    scene: Scene;
    /** The position of the first line shown. */
    from: number;
    /** How many lines are shown. */
    count: number;
    /** How many lines the scene has. */
    total: number;
  }

  let { scene, from, count, total }: Props = $props();

  const hasPrevious = $derived(from > 0);
  const hasNext = $derived(from + count < total);

  let wanted = $state<number | null>(null);
  // Told beside the button that was pressed: the page has a pager above the lines and one below.
  let trouble = $state.raw<Trouble | null>(null);

  async function show(position: number): Promise<void> {
    if (scene.isMoving) {
      return;
    }
    trouble = null;
    trouble = await scene.show(position);
    if (trouble === null) {
      await tick();
      document.getElementById(lineRowId(position + 1))?.focus();
    }
  }

  function showPrevious(): void {
    if (hasPrevious) {
      void show(from - LINES_SHOWN);
    }
  }

  function showNext(): void {
    if (hasNext) {
      void show(from + count);
    }
  }

  // A number past either end is taken for the nearest line there is.
  function showWanted(event: SubmitEvent): void {
    event.preventDefault();
    if (wanted !== null) {
      void show(Math.min(Math.max(Math.trunc(wanted), 1), total) - 1);
    }
  }
</script>

<div data-probe="pager">
  <p data-probe="shown-lines">
    {t('Lines {from} to {to} of {total}', { from: from + 1, to: from + count, total })}
  </p>
  <!-- Not disabled at an end of the scene or while the page moves: a disabled button loses the
    keyboard's focus. -->
  <button
    type="button"
    aria-disabled={hasPrevious && !scene.isMoving ? undefined : 'true'}
    onclick={showPrevious}
  >
    {t('Previous lines')}
  </button>
  <button
    type="button"
    aria-disabled={hasNext && !scene.isMoving ? undefined : 'true'}
    onclick={showNext}
  >
    {t('Next lines')}
  </button>
  <form novalidate onsubmit={showWanted}>
    <label>
      {t('Go to line')}
      <input type="number" bind:value={wanted}>
    </label>
    <button type="submit" aria-disabled={scene.isMoving ? 'true' : undefined}>{t('Show')}</button>
  </form>
  {#if trouble !== null}
    <div role="alert" data-probe="move-failed">
      <p>{t('The lines did not load')}</p>
      <p>{troubleText(trouble)}</p>
      <TechnicalDetails detail={troubleDetail(trouble)} isEnglish={true} />
    </div>
  {/if}
</div>
