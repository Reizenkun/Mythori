<script lang="ts">
  import { t } from 'yapyak';
  import HoldAdvice from '../../../../../../lib/components/hold-advice.svelte';
  import TechnicalDetails from '../../../../../../lib/components/technical-details.svelte';
  import { fieldName } from '../../../../../../lib/tools/model-fields/index.ts';
  import {
    holdDetail,
    holdReasonText,
    isCodedHold,
    sinceText,
  } from '../../../../../../lib/tools/role-holds/index.ts';
  import { runStateText } from '../../../../../../lib/tools/run-state/index.ts';
  import type { Standstill, Translation } from '../types/translation.ts';

  let { translation, standstill }: { translation: Translation; standstill: Standstill } = $props();

  function startRun(): void {
    if (translation.sending === null) {
      void translation.startRun();
    }
  }
</script>

{#if standstill.kind === 'run'}
  <p data-probe="translation-run" data-value={standstill.state ?? 'none'}>
    {runStateText(standstill.state)}
  </p>
  {#if standstill.state === 'paused'}
    <a href="/work">{t('Open the work progress')}</a>
  {:else if standstill.state !== 'stopping'}
    <!-- Never disabled: a disabled button would drop the focus while the command is out. -->
    <button
      type="button"
      aria-disabled={translation.sending !== null ? 'true' : undefined}
      onclick={startRun}
    >
      {t('Start work')}
    </button>
  {/if}
{:else}
  {@const { hold } = standstill}
  {@const since = sinceText(hold)}
  <div data-probe="translation-hold" data-value={hold.reason}>
    <p>{fieldName(hold.field)}</p>
    <p>{holdReasonText(hold.reason)}</p>
    {#if since !== null}
      <p>{since}</p>
    {/if}
    <TechnicalDetails detail={holdDetail(hold)} isEnglish={isCodedHold(hold)} />
    <HoldAdvice />
  </div>
{/if}
