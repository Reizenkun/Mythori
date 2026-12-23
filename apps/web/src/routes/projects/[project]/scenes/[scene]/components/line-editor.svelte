<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../../../../lib/tools/failure-text/index.ts';
  import { draftNoteText } from '../tools/scene-text.ts';
  import type { LineDraft } from '../types/drafts.ts';
  import type { Scene } from '../types/scene.ts';

  interface Props {
    scene: Scene;
    draft: LineDraft;
    /** The id of the text field: it takes the focus when the editor opens. */
    fieldid: string;
  }

  let { scene, draft, fieldid }: Props = $props();

  const note = $derived(draft.note);

  function save(event: SubmitEvent): void {
    event.preventDefault();
    void scene.save(draft.lineId);
  }
</script>

<form data-probe="line-editor" onsubmit={save}>
  <label class="block">
    {t('Translation')}
    <textarea
      id={fieldid}
      class="block w-full field-sizing-content"
      rows="2"
      lang={draft.language}
      value={draft.text}
      readonly={draft.isSaving}
      oninput={(event) => scene.drafts.edit(draft.lineId, event.currentTarget.value)}
    ></textarea>
  </label>
  <!-- In the editor for its whole life: a screen reader tells what changes inside a region, not a
    region that comes with its words. -->
  <div role="status" data-probe="editor-status">
    {#if draft.isSaving}
      <p>{t('Saving')}</p>
    {/if}
  </div>
  {#if note !== null}
    <div role="alert" data-probe="editor-note" data-value={note.kind}>
      <p>{draftNoteText(note)}</p>
      {#if note.kind === 'trouble'}
        <p>{troubleText(note.trouble)}</p>
        <TechnicalDetails detail={troubleDetail(note.trouble)} isEnglish={true} />
      {/if}
    </div>
  {/if}
  <!-- Not disabled while the text is saved: a disabled button loses the keyboard's focus. -->
  <button type="submit" aria-disabled={draft.isSaving ? 'true' : undefined}>{t('Save')}</button>
  <button
    type="button"
    aria-disabled={draft.isSaving ? 'true' : undefined}
    onclick={() => scene.drafts.cancel(draft.lineId)}
  >
    {t('Cancel')}
  </button>
</form>
