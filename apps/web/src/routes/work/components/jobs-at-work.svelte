<script lang="ts">
  import { JOBS_AT_WORK_LIMIT } from '@mythori/shared/contract/run-api.ts';
  import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { jobDetail } from '../tools/work-text.ts';

  let { jobs }: { jobs: RunSnapshot['jobsAtWork'] } = $props();
</script>

{#if jobs.length > 0}
  <h2>{t('Jobs in progress')}</h2>
  <ul>
    {#each jobs as job (job.id)}
      <li data-probe="job-at-work" data-value={job.id}>
        <p>{t('Job {id}', { id: String(job.id) })}</p>
        <TechnicalDetails detail={jobDetail(job)} isEnglish={false} />
      </li>
    {/each}
  </ul>
  {#if jobs.length >= JOBS_AT_WORK_LIMIT}
    <p data-probe="jobs-cut">{t('There may be more jobs than the list shows')}</p>
  {/if}
{/if}
