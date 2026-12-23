<script lang="ts">
  import { t } from 'yapyak';
  import FormNote from '../../../../../lib/components/form-note.svelte';
  import { touchedText } from '../../../../../lib/tools/fact-text/index.ts';
  import type { ListedKind } from '../../../../../lib/types/fact-edits.ts';
  import type { FactField, Facts } from '../types/facts.ts';
  import FactForm from './fact-form.svelte';

  interface Props {
    facts: Facts;
    kind: ListedKind;
    id: string;
    /** The id of the element that names the fact. */
    sourceid: string;
    /** The id "Edit" takes: the row leads the focus there when a control of its own goes away. */
    editid: string;
    /** The fields of the form, as the fact has them now. */
    fields: () => FactField[];
  }

  let { facts, kind, id, sourceid, editid, fields }: Props = $props();

  // One form is open at a time, so its first field has one id on the page.
  const START_ID = 'fact-form-start';

  const form = $derived(facts.openId === id ? facts.form : null);
  const confirmation = $derived(facts.confirmation?.id === id ? facts.confirmation : null);
  const failure = $derived(confirmation?.note ?? null);
  const saved = $derived(facts.saved?.id === id ? facts.saved : null);
  const status = $derived.by(() => {
    if (form?.isSaving || confirmation?.note === null) {
      return t('Saving');
    }
    if (form?.note?.kind === 'unchanged' || saved?.version === null) {
      return t('Nothing was changed');
    }
    return saved === null ? null : t('Saved');
  });

  // Where the lines the saved edit touches are shown; null when it touches none.
  const linesHref = $derived.by(() => {
    if (saved === null || saved.lines === 0 || facts.state.step !== 'shown') {
      return null;
    }
    return `/projects/${facts.state.answer.project.id}/facts/changes/${saved.version}`;
  });

  function edit(): void {
    if (!facts.open(kind, id, fields())) {
      document.getElementById(START_ID)?.focus();
    }
  }
</script>

<div data-focus-to="{START_ID} {editid}">
  {#if form !== null}
    <FactForm {facts} {form} fields={fields()} {sourceid} startid={START_ID} />
  {/if}
  <!-- There from the opening of the form or the press that confirms a value, and left there when
    it is saved: a screen reader tells what changes inside a region, not a region that comes with
    its words. -->
  {#if form !== null || confirmation !== null || saved !== null}
    <div role="status" data-probe="editor-status">
      {#if status !== null}
        <p>{status}</p>
      {/if}
      {#if saved !== null && linesHref !== null}
        <p><a href={linesHref}>{touchedText(saved.lines)}</a></p>
      {/if}
    </div>
  {/if}
  {#if failure !== null && failure.kind !== 'unchanged'}
    <FormNote note={failure} />
  {/if}
  {#if form === null}
    <button type="button" id={editid} aria-labelledby="{sourceid} {editid}" onclick={edit}>
      {t('Edit')}
    </button>
  {/if}
</div>
