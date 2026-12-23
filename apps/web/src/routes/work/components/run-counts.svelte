<script lang="ts">
  import type { RunReport, RunSnapshot } from '@mythori/shared/types/runs.ts';
  import { t } from 'yapyak';

  let { run }: { run: NonNullable<RunSnapshot['run']> } = $props();

  // The workspace's jobs that wait or run and are not this run's: a fresh job, or one an earlier run
  // left. One statement counts all three numbers, so they agree.
  const other = $derived(run.report.left - run.report.waiting - run.report.running);
</script>

{#snippet row(field: Exclude<keyof RunReport, 'left' | 'unlisted' | 'reasons'>, label: string)}
  <dt>{label}</dt>
  <dd data-probe="count" data-value={field}>{run.report[field]}</dd>
{/snippet}

{#if run.state === 'ended'}
  <p data-probe="counts-when">{t('Counted when the run ended')}</p>
{/if}
<dl>
  {@render row('jobs', t('Jobs in this run'))}
  {@render row('done', t('Done'))}
  {@render row('running', t('In progress'))}
  {@render row('waiting', t('Waiting in the queue'))}
  {@render row('failed', t('Failed'))}
  {@render row('stale', t('Closed as out of date'))}
  {@render row('split', t('Split into parts'))}
  {@render row('cancelled', t('Cancelled'))}
</dl>
<dl>
  <dt>{t('Other jobs waiting or in progress')}</dt>
  <dd data-probe="count" data-value="other">{other}</dd>
</dl>
