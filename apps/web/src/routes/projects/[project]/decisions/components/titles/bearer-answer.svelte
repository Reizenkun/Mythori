<script lang="ts">
  import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
  import { t } from 'yapyak';
  import { factRowId, noCharacterText } from '../../../../../../lib/tools/fact-text/index.ts';
  import { answerFieldId } from '../../tools/decision-groups.ts';
  import type { Decisions } from '../../types/decisions.ts';
  import AnswerForm from '../answer-form.svelte';

  interface Props {
    decisions: Decisions;
    row: DecisionRow;
    term: NonNullable<DecisionRow['term']>;
    /** The id of the element that names the title. */
    subjectid: string;
    projectId: string;
  }

  let { decisions, row, term, subjectid, projectId }: Props = $props();
</script>

<p>
  <a href="/projects/{projectId}/facts#{factRowId(term.id)}">
    {t('Say on the facts page who it is said of')}
  </a>
</p>
<!-- A person without a card: no character can be the answer. -->
<AnswerForm
  {decisions}
  {row}
  {subjectid}
  set={() => ({ bearers: [] })}
  words={noCharacterText()}
  buttonid={answerFieldId(row.id)}
/>
