<script lang="ts">
  import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
  import type { FormGender } from '@mythori/shared/types/project/facts.ts';
  import { t } from 'yapyak';
  import { fieldText, genderText } from '../../../../../../lib/tools/fact-text/index.ts';
  import type { FactEdit } from '../../../../../../lib/types/fact-edits.ts';
  import { answerFieldId } from '../../tools/decision-groups.ts';
  import type { Decisions } from '../../types/decisions.ts';
  import AnswerForm from '../answer-form.svelte';

  interface Props {
    decisions: Decisions;
    row: DecisionRow;
    term: NonNullable<DecisionRow['term']>;
    /** The id of the element that names the title. */
    subjectid: string;
    /** The language of the translation. */
    language: string;
    sourceLanguage: string;
  }

  let { decisions, row, term, subjectid, language, sourceLanguage }: Props = $props();

  const uid = $props.id();

  let texts = $state.raw<Partial<Record<FormGender, string>>>({});

  // Each form by the name of its field in the facts.
  const missing = $derived(new Map(term.missingForms.map((gender) => [`forms.${gender}`, gender])));
  const names = $derived([...missing.keys()]);

  function idOf(name: string): string {
    return name === names[0] ? answerFieldId(row.id) : `${uid}-${name}`;
  }

  function write(gender: FormGender, text: string): void {
    texts = { ...texts, [gender]: text };
  }

  function set(): FactEdit['set'] | null {
    const given = term.missingForms.flatMap((gender) => {
      const text = texts[gender] ?? '';
      return text.trim() === '' ? [] : [[gender, text]];
    });
    return given.length === 0 ? null : { forms: Object.fromEntries(given) };
  }
</script>

<ul data-probe="bearers">
  {#each term.bearers as { characterId, sourceName, gender } (characterId)}
    <li>
      <span lang={sourceLanguage}>{sourceName}</span>
      <span>{gender === null ? t('The gender is not known') : genderText(gender)}</span>
    </li>
  {/each}
</ul>
<AnswerForm {decisions} {row} {subjectid} {set} {names}>
  {#snippet field(isSaving, name)}
    {@const gender = missing.get(name)}
    {#if gender !== undefined}
      <label class="block" for={idOf(name)}>
        <span id="{uid}-{gender}-label">{fieldText(name)}</span>
        <textarea
          id={idOf(name)}
          {name}
          class="block w-full field-sizing-content"
          rows="1"
          lang={language}
          aria-labelledby="{subjectid} {uid}-{gender}-label"
          value={texts[gender] ?? ''}
          readonly={isSaving}
          oninput={(event) => write(gender, event.currentTarget.value)}
        ></textarea>
      </label>
      {#if term.target !== null}
        {@const { target } = term}
        <button
          type="button"
          id="{uid}-{gender}-same"
          data-probe="same-form"
          aria-labelledby="{uid}-{gender}-label {uid}-{gender}-same"
          aria-disabled={isSaving ? 'true' : undefined}
          onclick={() => {
            if (!isSaving) {
              write(gender, target);
            }
          }}
        >
          {t('Same as the translation')}
        </button>
      {/if}
    {/if}
  {/snippet}
</AnswerForm>
