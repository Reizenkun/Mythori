<script lang="ts">
  import type { RoleHoldView } from '@mythori/shared/types/runs.ts';
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { fieldName } from '../../../lib/tools/model-fields/index.ts';
  import {
    holdDetail,
    holdReasonText,
    isCodedHold,
    sinceText,
  } from '../../../lib/tools/role-holds/index.ts';

  let { holds }: { holds: RoleHoldView[] } = $props();
</script>

<!-- One region for the page's whole life: a screen reader tells what changes inside it. Only the
  number stands in it: the rows can change at every renewal, and would be read aloud each time. -->
<div role="status" data-probe="holds-status">
  {#if holds.length > 0}
    <h2>
      {t('{count, plural, one {# model is waiting} other {# models are waiting}}', {
        count: holds.length,
      })}
    </h2>
  {/if}
</div>
{#if holds.length > 0}
  <ul>
    {#each holds as hold (hold.field)}
      {@const since = sinceText(hold)}
      <li data-probe="hold" data-value={hold.field}>
        <p>{fieldName(hold.field)}</p>
        <p data-probe="hold-reason" data-value={hold.reason}>{holdReasonText(hold.reason)}</p>
        {#if since !== null}
          <p data-probe="hold-since">{since}</p>
        {/if}
        <TechnicalDetails detail={holdDetail(hold)} isEnglish={isCodedHold(hold)} />
      </li>
    {/each}
  </ul>
  <p data-probe="holds-advice">{t('Change the model, replace the key or check the service')}</p>
  <a href="/settings" data-probe="holds-settings">{t('Open the settings')}</a>
{/if}
