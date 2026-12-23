<script lang="ts">
  import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
  import { fieldText } from '../../../../../lib/tools/fact-text/index.ts';
  import type { FactEdit } from '../../../../../lib/types/fact-edits.ts';
  import { answerFieldId } from '../tools/decision-groups.ts';
  import type { Decisions } from '../types/decisions.ts';
  import AnswerForm from './answer-form.svelte';

  interface Props {
    decisions: Decisions;
    row: DecisionRow;
    /** The id of the element that names the character. */
    subjectid: string;
    /** The language of the name. */
    language: string;
  }

  let { decisions, row, subjectid, language }: Props = $props();

  const uid = $props.id();

  let name = $state('');

  function set(): FactEdit['set'] | null {
    return name.trim() === '' ? null : { name };
  }
</script>

<AnswerForm {decisions} {row} {subjectid} {set}>
  {#snippet field(isSaving)}
    <label class="block" for={answerFieldId(row.id)}>
      <span id="{uid}-label">{fieldText('name')}</span>
      <input
        type="text"
        id={answerFieldId(row.id)}
        name="name"
        class="block w-full"
        lang={language}
        aria-labelledby="{subjectid} {uid}-label"
        readonly={isSaving}
        bind:value={name}
      >
    </label>
  {/snippet}
</AnswerForm>
