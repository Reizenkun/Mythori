<script lang="ts">
  import { FACT_CHANGE_NOT_FOUND } from '@mythori/shared/contract/facts-api.ts';
  import { PROJECT_NOT_FOUND } from '@mythori/shared/contract/projects-api.ts';
  import { untrack } from 'svelte';
  import { t } from 'yapyak';
  import PageLinks from '../../../../../../lib/components/page-links.svelte';
  import ReadingFailure from '../../../../../../lib/components/reading-failure.svelte';
  import {
    changedFacts,
    touchedText,
    waitingText,
  } from '../../../../../../lib/tools/fact-text/index.ts';
  import { handOverFocus, PAGE_HEAD } from '../../../../../../lib/tools/focus/index.ts';
  import { momentText } from '../../../../../../lib/tools/moments/index.ts';
  import { createReading } from '../../../../../../lib/tools/reading/index.ts';
  import type { PageProps } from './$types';
  import ChangedFact from './components/changed-fact.svelte';
  import TouchedLines from './components/touched-lines.svelte';
  import { readChange, readChangeLines } from './tools/read-change.ts';

  let { data }: PageProps = $props();

  // Each by itself: another window of the lines leaves the correction on the page as it is.
  const projectId = $derived(data.projectId);
  const version = $derived(data.version);
  const from = $derived(data.from);
  const correction = $derived.by(() => {
    const asked = { projectId, version };
    return createReading((signal) => readChange(asked, signal));
  });
  const lines = $derived.by(() => {
    const [asked, first] = [{ projectId, version }, from];
    return createReading((signal) => readChangeLines(asked, first, signal));
  });
  const shown = $derived(correction.state);
  const shownLines = $derived(lines.state);
  // Why the correction is not there, when there is nothing to try again for.
  const unknown = $derived.by(() => {
    if (shown.step !== 'failed' || shown.trouble.status !== 'refused') {
      return null;
    }
    switch (shown.trouble.refusal.code) {
      case FACT_CHANGE_NOT_FOUND:
        return t('This correction is not in the project');
      case PROJECT_NOT_FOUND:
        return t('This project is not in the database');
      default:
        return null;
    }
  });

  // A good reading takes "Try again" off the page.
  handOverFocus(() => {
    void correction.state;
    void lines.state;
  });

  $effect(() => {
    const opened = correction;
    untrack(() => void opened.load());
    return () => opened.stop();
  });

  $effect(() => {
    const opened = lines;
    untrack(() => void opened.load());
    return () => opened.stop();
  });

  function readAgain(): void {
    void correction.load();
    void lines.load();
  }
</script>

<svelte:head><title>{t('Correction in Mythori')}</title></svelte:head>

<main data-focus-to={PAGE_HEAD}>
  <PageLinks current="projects" />
  <p><a href="/projects/{projectId}/facts">{t('Back to the facts')}</a></p>
  <h1 id={PAGE_HEAD} tabindex="-1">{t('Correction')}</h1>
  <!-- One region for the page's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status" data-probe="correction-status">
    {#if correction.isOut}
      <p>{t('Reading the correction')}</p>
    {:else if shown.step === 'shown' && shown.value.change.lines > 0 && lines.isOut}
      <p>{t('Reading the lines')}</p>
    {/if}
  </div>
  {#if shown.step === 'failed'}
    <ReadingFailure
      words={unknown ?? t('The correction did not load')}
      trouble={unknown === null ? shown.trouble : null}
      isOut={correction.isOut}
      onretry={readAgain}
    />
  {:else if shown.step === 'shown'}
    {@const { project, change, names } = shown.value}
    {@const { sourceLanguage } = project}
    {@const fact = change.rows[0]?.fact}
    <p data-probe="project-name">{project.name}</p>
    <p data-probe="correction-moment">
      <time datetime={new Date(change.at).toISOString()}>{momentText(change.at)}</time>
    </p>
    {#each changedFacts(change.rows) as changed (changed.factId)}
      <ChangedFact fact={changed} {names} {projectId} {sourceLanguage} />
    {/each}
    <div data-probe="correction-counts">
      {#if change.lines === 0 && fact !== 'narrator'}
        <p>{t('No line says or names it')}</p>
      {:else}
        <p>{touchedText(change.lines, fact)}</p>
        <p>{waitingText(change.waiting)}</p>
        <p>
          {t(
            'Of these, changed last by a human or on his word: {count}. A new translation keeps them.',
            {
              count: change.waitingKept,
            },
          )}
        </p>
        {#if change.severalBearers > 0}
          <p>
            {t('Lines where several characters bear the title: {count}', {
              count: change.severalBearers,
            })}
          </p>
        {/if}
      {/if}
    </div>
    {#if change.lines > 0}
      {#if shownLines.step === 'failed'}
        <ReadingFailure
          words={t('The lines did not load')}
          trouble={shownLines.trouble}
          isOut={lines.isOut}
          onretry={() => void lines.load()}
        />
      {:else if shownLines.step === 'shown'}
        <TouchedLines
          change={{ projectId, version }}
          answer={shownLines.value}
          {from}
          total={change.lines}
          {sourceLanguage}
        />
      {/if}
    {/if}
  {/if}
</main>
