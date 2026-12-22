<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { t } from 'yapyak';
  import PageLinks from '../../lib/components/page-links.svelte';
  import TechnicalDetails from '../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../lib/tools/failure-text/index.ts';
  import { PAGE_HEAD } from '../../lib/tools/focus/index.ts';
  import type { Trouble } from '../../lib/types/trouble.ts';
  import FailureReasons from './components/failure-reasons.svelte';
  import JobsAtWork from './components/jobs-at-work.svelte';
  import RunControls from './components/run-controls.svelte';
  import RunCounts from './components/run-counts.svelte';
  import StreamNote from './components/stream-note.svelte';
  import WaitingRoles from './components/waiting-roles.svelte';
  import { createWork } from './tools/work.svelte.ts';
  import { windowWorkDoors } from './tools/work-doors.ts';
  import { controlsOf, runStateText } from './tools/work-text.ts';

  const work = createWork(windowWorkDoors());
  const shown = $derived(work.snapshot);
  const isLoading = $derived(
    shown.step === 'loading' || (shown.step === 'failed' && work.isReading),
  );

  const actions = $derived.by(() => {
    switch (shown.step) {
      case 'loading':
        return [];
      case 'failed':
        return controlsOf('unknown');
      case 'shown':
        return controlsOf(shown.snapshot.run?.state ?? null);
    }
  });

  // Takes the focus when the control that had it leaves the page.
  let head = $state<HTMLHeadingElement>();

  // A reading, the stream or a command can take a control off the page while it has the focus: the
  // heading takes it then. Read before the page changes, while that control is still known. A focus
  // that something else took meanwhile, or that was on nothing before, is left where it is. A
  // control that was only moved on the page gets the focus back, and the page stays where it is: the
  // user may be reading elsewhere.
  $effect.pre(() => {
    void work.snapshot;
    void work.stream;
    void work.note;
    const held = document.activeElement;
    void tick().then(() => {
      if (document.activeElement !== document.body) {
        return;
      }
      if (held?.isConnected === false) {
        head?.focus();
      } else if (held instanceof HTMLElement && held !== document.body) {
        held.focus({ preventScroll: true });
      }
    });
  });

  onMount(() => {
    work.start();
    return () => work.stop();
  });

  function readAgain(): void {
    if (!work.isReading) {
      void work.reread();
    }
  }
</script>

<svelte:head><title>{t('Work progress in Mythori')}</title></svelte:head>

{#snippet failedReading(name: string, words: string, trouble: Trouble)}
  <div role="alert" data-probe={name}>
    <p>{words}</p>
    <p>{troubleText(trouble)}</p>
    <TechnicalDetails detail={troubleDetail(trouble)} isEnglish={true} />
  </div>
  <!-- Never disabled: a disabled button would drop the focus while the reading is out. -->
  <button
    type="button"
    data-probe="snapshot-reread"
    aria-disabled={work.isReading ? 'true' : undefined}
    onclick={readAgain}
  >
    {t('Try again')}
  </button>
{/snippet}

<main>
  <PageLinks current="work" />
  <h1 id={PAGE_HEAD} tabindex="-1" bind:this={head}>{t('Work progress')}</h1>
  <!-- One region for the page's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status" data-probe="work-status">
    {#if work.sending !== null}
      <p>{t('Sending the command')}</p>
    {:else if isLoading}
      <p>{t('Loading the progress')}</p>
    {:else if shown.step === 'shown'}
      <p data-probe="run-state" data-value={shown.snapshot.run?.state ?? 'none'}>
        {runStateText(shown.snapshot.run?.state ?? null)}
      </p>
    {/if}
  </div>
  <StreamNote stream={work.stream} />
  {#if shown.step === 'failed'}
    {@render failedReading('snapshot-failed', t('The progress did not load'), shown.trouble)}
  {:else if shown.step === 'shown' && shown.stale !== null}
    {@render failedReading('snapshot-stale', t('What is shown may be out of date'), shown.stale)}
  {/if}
  <RunControls {work} {actions} />
  <!-- In the page before the first reading and after a failed one too: the region in it must stand
    there before its words come. -->
  <WaitingRoles holds={shown.step === 'shown' ? shown.snapshot.holds : []} />
  <!-- In no status region: these numbers change with every reading, and would be read aloud without
    end. -->
  {#if shown.step === 'shown' && shown.snapshot.run !== null}
    <RunCounts run={shown.snapshot.run} />
    <FailureReasons report={shown.snapshot.run.report} />
  {/if}
  {#if shown.step === 'shown'}
    <JobsAtWork jobs={shown.snapshot.jobsAtWork} />
  {/if}
</main>
