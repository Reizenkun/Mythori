<script lang="ts">
  import type { RunReport, RunSnapshot } from '@mythori/shared/types/runs.ts';
  import { t } from 'yapyak';

  let { run }: { run: NonNullable<RunSnapshot['run']> } = $props();
</script>

{#snippet row(field: Exclude<keyof RunReport, 'unlisted' | 'reasons'>, label: string)}
  <dt>{label}</dt>
  <dd data-probe="count" data-value={field}>{run.report[field]}</dd>
{/snippet}

<dl>
  {@render row('jobs', t('Jobs in this run'))}
  {@render row('done', t('Done'))}
  {@render row('running', t('In progress'))}
  {@render row('waiting', t('Waiting in the queue'))}
  {@render row('failed', t('Failed'))}
  {@render row('stale', t('Closed as out of date'))}
  {@render row('split', t('Split into parts'))}
  {@render row('cancelled', t('Cancelled'))}
  <!-- The whole workspace's jobs, not this run's: they are what is left only once the run is over. -->
  {#if run.state === 'ended'}
    {@render row('left', t('Still in the queue after the run'))}
  {/if}
</dl>
