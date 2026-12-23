<script lang="ts">
  import type { SceneJob } from '@mythori/shared/types/project/projects-api.ts';
  import type { RunSnapshot } from '@mythori/shared/types/runs.ts';
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../../../../lib/components/technical-details.svelte';
  import { jobFailureText, joinedDetail } from '../../../../../../lib/tools/failure-text/index.ts';
  import { standstillOf } from '../tools/translation.svelte.ts';
  import {
    missedAtText,
    missedTexts,
    progressText,
    reasoningLeftOutText,
    writtenText,
  } from '../tools/translation-text.ts';
  import type { Translation } from '../types/translation.ts';
  import TranslationStandstill from './translation-standstill.svelte';

  interface Props {
    translation: Translation;
    job: SceneJob;
    run: RunSnapshot;
    /** How many lines the scene has. */
    total: number;
  }

  let { translation, job, run, total }: Props = $props();

  const standstill = $derived(standstillOf(job, run));
  const isOver = $derived(job.status !== 'queued' && job.status !== 'running');
  // The counts of a job that is over.
  const counts = $derived(isOver ? job.progress : null);
  const missed = $derived(counts === null ? [] : missedTexts(counts));
  const missedAt = $derived(counts === null ? null : missedAtText(counts));
  const reasoningLeftOut = $derived(counts === null ? null : reasoningLeftOutText(counts));
</script>

{#snippet failure()}
  <p>{jobFailureText(job.errorClass)}</p>
  <!-- With no words of its own a failure has only its class there: a code. -->
  <TechnicalDetails
    detail={joinedDetail(job.errorClass, job.reason)}
    isEnglish={job.reason === null || job.reason.trim() === ''}
  />
{/snippet}

{#if job.status === 'running'}
  <p data-probe="translation-progress">{progressText(job.progress, total)}</p>
{:else if job.status === 'failed'}
  <div role="alert" data-probe="translation-failed">
    <p>{t('The translation failed')}</p>
    {@render failure()}
  </div>
{:else if job.status === 'queued' && job.errorClass !== null}
  <div data-probe="translation-retry">
    <p>{t('The last try failed. The translation will be tried again.')}</p>
    {@render failure()}
  </div>
{/if}
{#if standstill !== null}
  <TranslationStandstill {translation} {standstill} />
{/if}
{#if counts !== null}
  <div data-probe="translation-counts">
    <!-- The status of a translation that was done tells it already. -->
    {#if job.status !== 'done'}
      <p>{writtenText(counts.written)}</p>
    {/if}
    {#if counts.kept > 0}
      <p>{t('Kept as a human left them: {kept}', { kept: counts.kept })}</p>
    {/if}
    {#each missed as text (text)}
      <p>{text}</p>
    {/each}
    {#if missedAt !== null}
      <p>{missedAt}</p>
    {/if}
    {#if reasoningLeftOut !== null}
      <p>{reasoningLeftOut}</p>
    {/if}
  </div>
{/if}
