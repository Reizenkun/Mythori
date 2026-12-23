<script lang="ts">
  import { PROJECT_NOT_FOUND } from '@mythori/shared/contract/projects-api.ts';
  import { untrack } from 'svelte';
  import { t } from 'yapyak';
  import PageLinks from '../../../../lib/components/page-links.svelte';
  import ReadingFailure from '../../../../lib/components/reading-failure.svelte';
  import { handOverFocus, PAGE_HEAD } from '../../../../lib/tools/focus/index.ts';
  import type { PageProps } from './$types';
  import DecisionGroup from './components/decision-group.svelte';
  import FactsCheck from './components/facts-check.svelte';
  import { groupKey } from './tools/decision-groups.ts';
  import { statusTexts } from './tools/decision-text.ts';
  import { createDecisions } from './tools/decisions.svelte.ts';
  import { windowDecisionsDoors } from './tools/decisions-doors.ts';

  let { data }: PageProps = $props();

  const CHECK_ID = 'check-facts';

  // One project's page can turn into another's without leaving the window: each project has a
  // state of its own.
  const decisions = $derived(createDecisions(windowDecisionsDoors(data.projectId)));
  const shown = $derived(decisions.state);
  const isUnknown = $derived(
    shown.step === 'failed' &&
      shown.trouble.status === 'refused' &&
      shown.trouble.refusal.code === PROJECT_NOT_FOUND,
  );
  const texts = $derived(statusTexts(decisions));

  // A good reading takes "Try again" and "Show more" off the page, an answer its row, and either a
  // whole group.
  handOverFocus(() => {
    void decisions.state;
    void decisions.lists;
  });

  $effect(() => {
    const opened = decisions;
    untrack(() => void opened.load());
    return () => opened.stop();
  });
</script>

<svelte:head><title>{t('Decisions in Mythori')}</title></svelte:head>

<main data-focus-to={PAGE_HEAD}>
  <PageLinks current="projects" />
  <p><a href="/projects/{data.projectId}">{t('Back to the project')}</a></p>
  <h1 id={PAGE_HEAD} tabindex="-1">{t('Decisions')}</h1>
  {#if shown.step === 'shown'}
    <p data-probe="project-name">{shown.answer.project.name}</p>
  {/if}
  <!-- One region for the page's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status" data-probe="decisions-status">
    {#each texts as text (text)}
      <p>{text}</p>
    {/each}
  </div>
  {#if shown.step === 'failed'}
    <ReadingFailure
      words={isUnknown ? t('This project is not in the database') : t('The decisions did not load')}
      trouble={isUnknown ? null : shown.trouble}
      isOut={decisions.isReading}
      onretry={() => void decisions.load()}
    />
  {:else if shown.step === 'shown'}
    {@const { project, factsVersion, checkedAt, groups } = shown.answer}
    {#if shown.stale !== null}
      <ReadingFailure
        words={t('What is shown may be out of date')}
        trouble={shown.stale}
        isOut={decisions.isReading || decisions.isBusy}
        onretry={() => void decisions.load()}
      />
    {/if}
    {#if factsVersion > 0}
      <FactsCheck {decisions} {checkedAt} buttonid={CHECK_ID} />
    {/if}
    <div data-focus-to={CHECK_ID}>
      {#each groups as group (groupKey(group))}
        <DecisionGroup {decisions} {group} {project} />
      {/each}
    </div>
  {/if}
</main>
