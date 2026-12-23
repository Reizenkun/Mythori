<script lang="ts">
  import { untrack } from 'svelte';
  import { t } from 'yapyak';
  import FieldRefused from '../../../../../../lib/components/facts/field-refused.svelte';
  import NarratorAnswer from '../../../../../../lib/components/facts/narrator-answer.svelte';
  import FormNote from '../../../../../../lib/components/form-note.svelte';
  import ReadingFailure from '../../../../../../lib/components/reading-failure.svelte';
  import { readFacts } from '../../../../../../lib/tools/facts/index.ts';
  import { handOverFocus, PAGE_HEAD } from '../../../../../../lib/tools/focus/index.ts';
  import { createReading } from '../../../../../../lib/tools/reading/index.ts';
  import { createNarrator } from '../tools/narrator.svelte.ts';
  import { windowNarratorDoors } from '../tools/scene-doors.ts';
  import { narratorText } from '../tools/scene-text.ts';

  interface Props {
    projectId: string;
    sceneId: string;
  }

  let { projectId, sceneId }: Props = $props();

  const uid = $props.id();

  const narrator = $derived(createNarrator(windowNarratorDoors(projectId, sceneId)));
  // Read by the control, once a first person is chosen.
  const cast = $derived.by(() => {
    const ofProject = projectId;
    return createReading((signal) => readFacts(ofProject, signal));
  });
  const { reading, form, outcome } = $derived(narrator);
  const shown = $derived(reading.state);
  const told = $derived(shown.step === 'shown' ? shown.value.narrator : null);
  const note = $derived(form?.note ?? null);
  const status = $derived.by(() => {
    if (form?.isSaving) {
      return t('Saving');
    }
    if (reading.isOut) {
      return t('Reading the narrator');
    }
    if (note?.kind === 'unchanged') {
      return t('Give an answer first');
    }
    if (outcome === null) {
      return null;
    }
    return outcome === 'saved' ? t('Saved') : t('Nothing was changed');
  });

  // "Change" gives its place to the form, and takes it back. A good reading takes "Try again" off
  // the page.
  handOverFocus(() => {
    void reading.state;
    void form;
  });

  $effect(() => {
    const opened = narrator;
    untrack(() => void opened.reading.load());
    return () => opened.stop();
  });

  $effect(() => {
    const opened = cast;
    return () => opened.stop();
  });

  function save(event: SubmitEvent): void {
    event.preventDefault();
    void narrator.save();
  }
</script>

<div data-probe="narrator" data-focus-to="{uid}-person {uid}-change">
  {#if shown.step === 'shown'}
    <p id="{uid}-line" data-probe="narrator-line">{narratorText(told)}</p>
    {#if told !== null && told.humanFields.length > 0}
      <p data-probe="narrator-set-by">{t('Set by a human')}</p>
    {/if}
    {#if form === null}
      <button
        type="button"
        id="{uid}-change"
        aria-labelledby="{uid}-line {uid}-change"
        onclick={() => narrator.open()}
      >
        {t('Change')}
      </button>
    {/if}
  {:else if shown.step === 'failed'}
    <ReadingFailure
      words={t('The narrator did not load')}
      trouble={shown.trouble}
      isOut={reading.isOut}
      onretry={() => void reading.load()}
    />
  {/if}
  {#if form !== null}
    <form data-probe="narrator-form" onsubmit={save}>
      <NarratorAnswer
        choice={form.choice}
        onchange={(choice) => narrator.choose(choice)}
        {cast}
        teller={told?.character}
        id="{uid}-person"
        subjectid={PAGE_HEAD}
        isSaving={form.isSaving}
      />
      {#if note?.kind === 'refused'}
        {#each note.fields as field (field)}
          <FieldRefused {field} />
        {/each}
      {:else if note !== null && note.kind !== 'unchanged'}
        <FormNote {note} />
      {/if}
      <!-- Not disabled while it is saved: a disabled button loses the keyboard's focus. -->
      <button type="submit" aria-disabled={form.isSaving ? 'true' : undefined}>{t('Save')}</button>
      <button
        type="button"
        aria-disabled={form.isSaving ? 'true' : undefined}
        onclick={() => narrator.cancel()}
      >
        {t('Cancel')}
      </button>
    </form>
  {/if}
  <!-- There before its words: a screen reader tells what changes inside a region. -->
  <div role="status" data-probe="narrator-status">
    {#if status !== null}
      <p>{status}</p>
    {/if}
  </div>
</div>
