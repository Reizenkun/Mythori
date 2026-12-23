<script lang="ts">
  import { untrack } from 'svelte';
  import { t } from 'yapyak';
  import PageLinks from '../../../../../lib/components/page-links.svelte';
  import ReadingFailure from '../../../../../lib/components/reading-failure.svelte';
  import StreamNote from '../../../../../lib/components/stream-note.svelte';
  import { handOverFocus, PAGE_HEAD } from '../../../../../lib/tools/focus/index.ts';
  import { sceneName } from '../../../../../lib/tools/scenes/index.ts';
  import type { PageProps } from './$types';
  import LineRow from './components/line-row.svelte';
  import LinesPager from './components/lines-pager.svelte';
  import NarratorLine from './components/narrator-line.svelte';
  import TranslationState from './components/translation-state.svelte';
  import { keptDrafts } from './tools/drafts.svelte.ts';
  import { createScene } from './tools/scene.svelte.ts';
  import { windowSceneDoors } from './tools/scene-doors.ts';

  let { data }: PageProps = $props();

  // One scene's page can turn into another's without leaving the window: each scene has a state of
  // its own.
  const scene = $derived(
    createScene(
      data.sceneId,
      windowSceneDoors(data.projectId, data.sceneId),
      keptDrafts(data.sceneId),
    ),
  );
  const shown = $derived(scene.lines);
  // Only what the user waits for is told: a reading behind the lines that are shown is not.
  const isWaited = $derived(
    shown.step === 'loading' || (shown.step === 'failed' && scene.isReading) || scene.isMoving,
  );

  // The lines that are open for editing and not on the page: their texts wait for the user.
  const openElsewhere = $derived.by(() => {
    const ids = new Set(shown.step === 'shown' ? shown.answer.lines.map(({ id }) => id) : []);
    const drafts = Object.values(scene.drafts.byLine).filter(({ lineId }) => !ids.has(lineId));
    return drafts.map(({ number }) => number).sort((a, b) => a - b);
  });

  // A reading and the stream can take a control off the page while it has the focus.
  handOverFocus(() => {
    void scene.lines;
    void scene.stream;
    void scene.translation.state;
    void scene.translation.note;
  });

  $effect(() => {
    const opened = scene;
    untrack(() => opened.start());
    return () => opened.stop();
  });

  function readAgain(): void {
    if (!scene.isReading) {
      void scene.reread();
    }
  }
</script>

<svelte:head><title>{t('Scene in Mythori')}</title></svelte:head>

{#snippet pager()}
  {#if shown.step === 'shown'}
    <LinesPager
      {scene}
      from={shown.from}
      count={shown.answer.lines.length}
      total={shown.answer.scene.lines}
    />
  {/if}
{/snippet}

<main data-focus-to={PAGE_HEAD}>
  <PageLinks current="projects" />
  <p><a href="/projects/{data.projectId}">{t('Back to the project')}</a></p>
  <h1 id={PAGE_HEAD} tabindex="-1">
    {shown.step === 'shown' ? sceneName(shown.answer.scene) : t('Scene')}
  </h1>
  <!-- One region for the page's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status" data-probe="lines-status">
    {#if isWaited}
      <p>{t('Reading the lines')}</p>
    {:else if shown.step === 'shown' && shown.answer.lines.length === 0}
      <p>{t('This scene has no lines')}</p>
    {/if}
  </div>
  <StreamNote stream={scene.stream} />
  {#if shown.step === 'failed'}
    <ReadingFailure
      words={t('The lines did not load')}
      trouble={shown.trouble}
      isOut={scene.isReading}
      onretry={readAgain}
    />
  {:else if shown.step === 'shown'}
    <NarratorLine projectId={data.projectId} sceneId={data.sceneId} />
    {#if shown.answer.scene.lines > 0}
      <TranslationState
        translation={scene.translation}
        language={shown.answer.language}
        total={shown.answer.scene.lines}
        hasTexts={shown.answer.lines.some(
          ({ translation }) => (translation?.text ?? null) !== null,
        )}
      />
    {/if}
    {#if shown.stale !== null}
      <ReadingFailure
        words={t('What is shown may be out of date')}
        trouble={shown.stale}
        isOut={scene.isReading}
        onretry={readAgain}
      />
    {/if}
    {#if openElsewhere.length > 0}
      <p data-probe="open-elsewhere">
        {t('Open for editing on other lines: {numbers}', { numbers: openElsewhere.join(', ') })}
      </p>
    {/if}
    {#if shown.answer.lines.length > 0}
      {@render pager()}
      <ol>
        {#each shown.answer.lines as line (line.id)}
          <LineRow {scene} {line} language={shown.answer.language} />
        {/each}
      </ol>
      {@render pager()}
    {/if}
  {/if}
</main>
