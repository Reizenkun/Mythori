<script lang="ts">
  import { gender } from '@mythori/shared/schemas/project/facts.ts';
  import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
  import { t } from 'yapyak';
  import { fieldText, genderText } from '../../../../../lib/tools/fact-text/index.ts';
  import type { FactEdit } from '../../../../../lib/types/fact-edits.ts';
  import { answerFieldId } from '../tools/decision-groups.ts';
  import type { Decisions } from '../types/decisions.ts';
  import AnswerForm from './answer-form.svelte';

  interface Props {
    decisions: Decisions;
    row: DecisionRow;
    /** The id of the element that names the character. */
    subjectid: string;
  }

  let { decisions, row, subjectid }: Props = $props();

  // Different people behind one name have no gender in common: the card becomes that of a role.
  const ROLE = 'isRole';

  const uid = $props.id();

  let chosen = $state('');

  function set(): FactEdit['set'] | null {
    if (chosen === '') {
      return null;
    }
    return chosen === ROLE ? { isRole: true } : { gender: chosen };
  }
</script>

<AnswerForm {decisions} {row} {subjectid} {set}>
  {#snippet field(isSaving)}
    <label for={answerFieldId(row.id)}>
      <span id="{uid}-label">{fieldText('gender')}</span>
      <select
        id={answerFieldId(row.id)}
        name="gender"
        aria-labelledby="{subjectid} {uid}-label"
        value={chosen}
        disabled={isSaving}
        onchange={(event) => {
          chosen = event.currentTarget.value;
        }}
      >
        <option value="">{t('Not known')}</option>
        {#each gender.options as option (option)}
          <option value={option}>{genderText(option)}</option>
        {/each}
        <option value={ROLE}>{fieldText(ROLE)}</option>
      </select>
    </label>
  {/snippet}
</AnswerForm>
