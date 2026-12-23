<script lang="ts">
  import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
  import type { Snippet } from 'svelte';
  import { t } from 'yapyak';
  import FormNote from '../../../../../lib/components/form-note.svelte';
  import type { FactEdit } from '../../../../../lib/types/fact-edits.ts';
  import type { Decisions } from '../types/decisions.ts';

  interface Props {
    decisions: Decisions;
    row: DecisionRow;
    /** The id of the element that names whom the decision is about. */
    subjectid: string;
    /** The fields of the card the answer sets; null while the user has given none. */
    set: () => FactEdit['set'] | null;
    /** The field that takes the answer; its argument says that the answer is being saved. */
    field: Snippet<[boolean]>;
  }

  let { decisions, row, subjectid, set, field }: Props = $props();

  const uid = $props.id();

  const answering = $derived(decisions.answering?.id === row.id ? decisions.answering : null);
  const note = $derived(answering?.note ?? null);
  const isSaving = $derived(answering !== null && note === null);

  function save(event: SubmitEvent): void {
    event.preventDefault();
    void decisions.answer(row, set());
  }
</script>

<form data-probe="answer" onsubmit={save}>
  {@render field(isSaving)}
  {#if note?.kind === 'refused'}
    <p role="alert" data-probe="field-refused">
      {t('This text is too long or holds a character Mythori cannot keep')}
    </p>
  {:else if note !== null && note.kind !== 'unchanged'}
    <FormNote {note} />
  {/if}
  <!-- There before its words: a screen reader tells what changes inside a region. -->
  <div role="status" data-probe="answer-status">
    {#if isSaving}
      <p>{t('Saving')}</p>
    {:else if note?.kind === 'unchanged'}
      <p>{t('Give an answer first')}</p>
    {/if}
  </div>
  <!-- Not disabled while an answer or a check is out: a disabled button loses the keyboard's
    focus. -->
  <button
    type="submit"
    id="{uid}-save"
    aria-labelledby="{subjectid} {uid}-save"
    aria-disabled={decisions.isBusy ? 'true' : undefined}
  >
    {t('Save')}
  </button>
</form>
