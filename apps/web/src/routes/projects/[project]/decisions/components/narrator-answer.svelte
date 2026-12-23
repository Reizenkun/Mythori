<script lang="ts">
  import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
  import type { FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
  import NarratorAnswer from '../../../../../lib/components/facts/narrator-answer.svelte';
  import { NOTHING_CHOSEN, narratorSet } from '../../../../../lib/tools/narrator/index.ts';
  import type { FactEdit } from '../../../../../lib/types/fact-edits.ts';
  import type { Reading } from '../../../../../lib/types/reading.ts';
  import { answerFieldId } from '../tools/decision-groups.ts';
  import type { Decisions } from '../types/decisions.ts';
  import AnswerForm from './answer-form.svelte';

  interface Props {
    decisions: Decisions;
    row: DecisionRow;
    /** The id of the element that names the scene. */
    subjectid: string;
    cast: Reading<FactsAnswer>;
    sourceLanguage: string;
  }

  let { decisions, row, subjectid, cast, sourceLanguage }: Props = $props();

  let choice = $state.raw(NOTHING_CHOSEN);

  function set(): FactEdit['set'] | null {
    return choice.person === '' ? null : narratorSet(choice);
  }
</script>

<AnswerForm {decisions} {row} {subjectid} {set}>
  {#snippet field(isSaving)}
    <NarratorAnswer
      {choice}
      onchange={(chosen) => {
        choice = chosen;
      }}
      {cast}
      id={answerFieldId(row.id)}
      {subjectid}
      {sourceLanguage}
      {isSaving}
    />
  {/snippet}
</AnswerForm>
