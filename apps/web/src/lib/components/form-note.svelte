<script lang="ts">
  import { formNoteText } from '../tools/fact-edits/index.ts';
  import { troubleDetail, troubleText } from '../tools/failure-text/index.ts';
  import type { FormNote } from '../types/fact-edits.ts';
  import TechnicalDetails from './technical-details.svelte';

  interface Props {
    note: Exclude<FormNote, { kind: 'unchanged' }>;
  }

  let { note }: Props = $props();
</script>

<div role="alert" data-probe="form-note" data-value={note.kind}>
  <p>{formNoteText(note)}</p>
  {#if note.kind === 'trouble'}
    <p>{troubleText(note.trouble)}</p>
    <TechnicalDetails detail={troubleDetail(note.trouble)} isEnglish={true} />
  {/if}
</div>
