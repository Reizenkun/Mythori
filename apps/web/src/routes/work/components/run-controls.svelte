<script lang="ts">
  import type { RunAction } from '@mythori/shared/types/runs.ts';
  import { tick } from 'svelte';
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import { isFocusLost } from '../tools/focus.ts';
  import type { Work } from '../types/work.ts';

  // tohead: puts the focus on the page's heading, when the button that had it is gone.
  let { work, actions, tohead }: { work: Work; actions: RunAction[]; tohead: () => void } =
    $props();

  function actionText(action: RunAction): string {
    switch (action) {
      case 'start':
        return t('Start work');
      case 'pause':
        return t('Pause');
      case 'resume':
        return t('Resume');
      case 'stop':
        return t('Stop');
      default:
        return action satisfies never;
    }
  }

  async function send(action: RunAction): Promise<void> {
    if (work.sending !== null) {
      return;
    }
    await work.act(action);
    await tick();
    if (isFocusLost()) {
      tohead();
    }
  }
</script>

<!-- Never disabled: a disabled button would drop the focus while the command is out. -->
{#each actions as action (action)}
  <button
    type="button"
    data-probe="run-action"
    data-value={action}
    aria-disabled={work.sending !== null ? 'true' : undefined}
    onclick={() => send(action)}
  >
    {actionText(action)}
  </button>
{/each}
{#if work.note !== null}
  <div role="alert" data-probe="control-note">
    {#if work.note.kind === 'no_run'}
      <p>{t('The work has already ended')}</p>
    {:else}
      <p>{t('The command did not go through')}</p>
      <p>{troubleText(work.note.trouble)}</p>
      <TechnicalDetails detail={troubleDetail(work.note.trouble)} isEnglish={true} />
    {/if}
  </div>
{/if}
