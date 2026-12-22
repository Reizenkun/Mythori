<script lang="ts">
  import type { RunReport } from '@mythori/shared/types/runs.ts';
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { isBareClass, reasonDetail, reasonText } from '../tools/work-text.ts';

  let { report }: { report: RunReport } = $props();
</script>

{#if report.reasons.length > 0 || report.unlisted > 0}
  <h2>{t('Why jobs were not done')}</h2>
  <ul>
    <!-- A report has one group for these three together, so they name a row while its count and its
      place change. -->
    {#each report.reasons as reason (JSON.stringify([reason.of, reason.errorClass, reason.reason]))}
      <li data-probe="reason">
        <p>{reasonText(reason)}</p>
        <p>{reason.count}</p>
        <TechnicalDetails detail={reasonDetail(reason)} isEnglish={isBareClass(reason)} />
      </li>
    {/each}
    {#if report.unlisted > 0}
      <li data-probe="reasons-unlisted">
        <p>{t('Other reasons')}</p>
        <p>{report.unlisted}</p>
      </li>
    {/if}
  </ul>
{/if}
