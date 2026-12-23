<script lang="ts">
  import { t } from 'yapyak';
  import ReadingFailure from '../../../../../../lib/components/reading-failure.svelte';
  import TechnicalDetails from '../../../../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../../../../lib/tools/failure-text/index.ts';
  import { isActive } from '../tools/translation.svelte.ts';
  import { translationNoteText, translationStatus } from '../tools/translation-text.ts';
  import type { Translation } from '../types/translation.ts';
  import TranslationJob from './translation-job.svelte';

  interface Props {
    translation: Translation;
    /** The language to translate into. */
    language: string;
    /** How many lines the scene has. */
    total: number;
    /** A line of the scene is known to have a translation. */
    hasTexts: boolean;
  }

  let { translation, language, total, hasTexts }: Props = $props();

  const uid = $props.id();

  const shown = $derived(translation.state);
  const note = $derived(translation.note);
  const status = $derived(translationStatus(translation));
  const isBusy = $derived(
    translation.sending !== null || (shown.step === 'shown' && isActive(shown.job)),
  );

  // The second click of a double click starts nothing: the first one may have brought another button
  // under the pointer. The window counts clicks by time and place, whatever they land on, and gives
  // a press by keyboard the count 0.
  function translate({ detail }: MouseEvent): void {
    if (detail <= 1 && !isBusy) {
      void translation.translate(language);
    }
  }

  function cancel({ detail }: MouseEvent): void {
    if (detail <= 1 && translation.sending === null) {
      void translation.cancel();
    }
  }

  function readAgain(): void {
    if (!translation.isReading) {
      void translation.reread();
    }
  }
</script>

<!-- The focus of a button that leaves goes to the words of what came of it, never to a button: a
  second press of the key would start a translation. -->
<div data-probe="translation" data-focus-to="{uid}-status">
  <!-- One region for the scene's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div id="{uid}-status" role="status" tabindex="-1" data-probe="translation-status">
    {#if status !== null}
      <p>{status}</p>
    {/if}
  </div>
  {#if shown.step === 'failed'}
    <ReadingFailure
      words={t('The state of the translation did not load')}
      trouble={shown.trouble}
      isOut={translation.isReading}
      onretry={readAgain}
    />
  {:else if shown.step === 'shown'}
    {#if shown.stale !== null}
      <ReadingFailure
        words={t('The state of the translation may be out of date')}
        trouble={shown.stale}
        isOut={translation.isReading}
        onretry={readAgain}
      />
    {/if}
    {#if shown.job !== null}
      <TranslationJob {translation} job={shown.job} run={shown.run} {total} />
    {/if}
    {#if isActive(shown.job)}
      <!-- Never disabled: a disabled button would drop the focus while the command is out. -->
      <button
        type="button"
        data-probe="translation-cancel"
        aria-disabled={translation.sending !== null ? 'true' : undefined}
        onclick={cancel}
      >
        {t('Cancel the translation')}
      </button>
    {/if}
    <!-- Never disabled: a disabled button would drop the focus while the command is out. -->
    <button
      type="button"
      aria-describedby="{uid}-kept"
      aria-disabled={isBusy ? 'true' : undefined}
      onclick={translate}
    >
      {shown.job !== null || hasTexts ? t('Translate again') : t('Translate scene')}
    </button>
    <!-- Told for every scene: the lines that are shown do not say whether the others have a text. -->
    <p id="{uid}-kept" data-probe="translation-kept-rule">
      {t(
        'Lines last changed or accepted by a human are kept. Lines written by a model are replaced.',
      )}
    </p>
  {/if}
  {#if note !== null}
    <div role="alert" data-probe="translation-note" data-value={note.kind}>
      <p>{translationNoteText(note)}</p>
      {#if note.kind === 'trouble'}
        <p>{troubleText(note.trouble)}</p>
        <TechnicalDetails detail={troubleDetail(note.trouble)} isEnglish={true} />
      {/if}
    </div>
  {/if}
</div>
