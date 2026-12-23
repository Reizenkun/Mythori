<script lang="ts">
  import TechnicalDetails from '../../../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../../../lib/tools/failure-text/index.ts';
  import { formNoteText } from '../tools/fact-text.ts';
  import type { FormNote } from '../types/facts.ts';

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
