<script lang="ts">
  import { t } from 'yapyak';
  import { backendFailureText } from '../tools/failure-text/index.ts';
  import { startBackend } from '../tools/shell/index.ts';
  import type { BackendWatch, ShellFailure } from '../types/shell.ts';

  let { watch }: { watch: BackendWatch | null } = $props();

  let isStarting = $state(false);
  // The refusal of the last press. Computed from the watch only to fall back to null at each new
  // one: a refusal answers the state the user pressed the button in.
  let refusal: ShellFailure | null = $derived.by(() => {
    void watch;
    return null;
  });

  // Nothing is shown while the backend runs, before the first watch and outside the program.
  const shown = $derived.by(() => {
    if (watch === null || watch.status === 'needs_program') {
      return null;
    }
    if (watch.status === 'unknown') {
      return { phase: watch.status, failure: watch.failure };
    }
    return watch.state.phase === 'running' ? null : watch.state;
  });

  async function start(): Promise<void> {
    refusal = null;
    isStarting = true;
    const answer = await startBackend();
    isStarting = false;
    if (answer.status === 'failed') {
      refusal = answer.failure;
    }
  }
</script>

{#snippet reason(failure: ShellFailure, name: 'backend' | 'start')}
  <p data-probe="{name}-failure" data-value={failure.code}>{backendFailureText(failure.code)}</p>
  <dl>
    <dt>{t('Technical details')}</dt>
    <dd data-probe="{name}-detail" lang="en">{failure.detail}</dd>
  </dl>
{/snippet}

{#if shown !== null}
  <div role="status" data-probe="backend-phase" data-value={shown.phase}>
    {#if shown.phase === 'starting'}
      <p>{t('The data service is starting')}</p>
    {:else if shown.phase === 'stopping'}
      <p>{t('The data service is stopping')}</p>
    {:else if shown.phase === 'stopped' && shown.failure === null}
      <p>{t('The data service is stopped')}</p>
    {/if}
    {#if shown.failure !== null}
      {@render reason(shown.failure, 'backend')}
    {/if}
  </div>
  {#if shown.phase === 'stopped'}
    <button type="button" data-probe="start-backend" disabled={isStarting} onclick={start}>
      {t('Start again')}
    </button>
  {/if}
{/if}
{#if refusal !== null}
  <div role="status">{@render reason(refusal, 'start')}</div>
{/if}
