<script lang="ts">
  import type { FactKind } from '@mythori/shared/types/project/facts.ts';
  import { t } from 'yapyak';
  import { touchedText } from '../../../../../lib/tools/fact-text/index.ts';
  import type { FactField, Facts } from '../types/facts.ts';
  import FactForm from './fact-form.svelte';

  interface Props {
    facts: Facts;
    kind: FactKind;
    id: string;
    /** The id of the element that names the fact. */
    sourceid: string;
    /** The fields of the form, as the fact has them now. */
    fields: () => FactField[];
  }

  let { facts, kind, id, sourceid, fields }: Props = $props();

  // One form is open at a time, so its first field has one id on the page.
  const START_ID = 'fact-form-start';

  const uid = $props.id();

  const form = $derived(facts.openId === id ? facts.form : null);
  const saved = $derived(facts.saved?.id === id ? facts.saved : null);
  const status = $derived.by(() => {
    if (form?.isSaving) {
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

<div data-focus-to="{START_ID} {uid}-edit">
  {#if form !== null}
    <FactForm {facts} {form} fields={fields()} {sourceid} startid={START_ID} />
  {/if}
  <!-- There from the opening of the form, and left there when a save closes it: a screen reader
    tells what changes inside a region, not a region that comes with its words. -->
  {#if form !== null || saved !== null}
    <div role="status" data-probe="editor-status">
      {#if status !== null}
        <p>{status}</p>
      {/if}
      {#if saved !== null && linesHref !== null}
        <p><a href={linesHref}>{touchedText(saved.lines)}</a></p>
      {/if}
    </div>
  {/if}
  {#if form === null}
    <button type="button" id="{uid}-edit" aria-labelledby="{sourceid} {uid}-edit" onclick={edit}>
      {t('Edit')}
    </button>
  {/if}
</div>
