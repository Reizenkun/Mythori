<script lang="ts">
  import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
  import type { Snippet } from 'svelte';
  import { t } from 'yapyak';
  import FieldRefused from '../../../../../lib/components/facts/field-refused.svelte';
  import FormNote from '../../../../../lib/components/form-note.svelte';
  import type { FactEdit } from '../../../../../lib/types/fact-edits.ts';
  import type { Decisions } from '../types/decisions.ts';

  interface Props {
    decisions: Decisions;
    row: DecisionRow;
    /** The id of the element that names whom the decision is about. */
    subjectid: string;
    /** The fields the answer sets; null while the user has given none. */
    set: () => FactEdit['set'] | null;
    /** The names of the fields of an answer that takes more than one. */
    names?: readonly string[];
    /** A field that takes the answer: whether that is being saved, and the field's name. */
    field?: Snippet<[boolean, string]>;
    /** The words of the button, when it is the answer by itself. */
    words?: string;
    /** The id of the button, when no field stands before it. */
    buttonid?: string;
  }

  const uid = $props.id();

  let {
    decisions,
    row,
    subjectid,
    set,
    names = ['answer'],
    field,
    words = t('Save'),
    buttonid = `${uid}-save`,
  }: Props = $props();

  const answering = $derived(decisions.answering?.id === row.id ? decisions.answering : null);
  const note = $derived(answering?.note ?? null);
  const isSaving = $derived(answering !== null && note === null);
  const refused = $derived(note?.kind === 'refused' ? note.fields : []);

  function save(event: SubmitEvent): void {
    event.preventDefault();
    void decisions.answer(row, set());
  }
</script>

<form data-probe="answer" onsubmit={save}>
  {#each names as name (name)}
    {@render field?.(isSaving, name)}
    {#if refused.includes(name)}
      <FieldRefused field={name} />
    {/if}
  {/each}
  {#each refused.filter((name) => !names.includes(name)) as name (name)}
    <FieldRefused field={name} />
  {/each}
  {#if note !== null && note.kind !== 'unchanged' && note.kind !== 'refused'}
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
    id={buttonid}
    aria-labelledby="{subjectid} {buttonid}"
    aria-disabled={decisions.isBusy ? 'true' : undefined}
  >
    {words}
  </button>
</form>
