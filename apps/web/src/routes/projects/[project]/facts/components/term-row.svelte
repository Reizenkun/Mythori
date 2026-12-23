<script lang="ts">
  import { formGender } from '@mythori/shared/schemas/project/facts.ts';
  import type { TermView } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';
  import {
    factRowId,
    fieldText,
    noCharacterText,
    termKindText,
  } from '../../../../../lib/tools/fact-text/index.ts';
  import { bearerKey, bearersIn } from '../tools/form-values.ts';
  import type { FactField, Facts, FieldValue } from '../types/facts.ts';
  import BearerName from './bearers/bearer-name.svelte';
  import FactEditor from './fact-editor.svelte';
  import FactValue from './fact-value.svelte';

  interface Props {
    facts: Facts;
    term: TermView;
    projectId: string;
    sourceLanguage: string;
    /** The language of the translation. */
    language: string;
  }

  let { facts, term, projectId, sourceLanguage, language }: Props = $props();

  const uid = $props.id();

  const isHeld = $derived(facts.form !== null || facts.confirmation?.note === null);
  const bearers = $derived(bearersIn(term));
  const bearerNames = $derived(term.bearers.map(({ sourceName }) => sourceName));

  function isHuman(field: string): boolean {
    return term.humanFields.includes(field);
  }

  // What the button beside a value does. An empty value has no button.
  function confirming(field: string, value: FieldValue | null): (() => void) | undefined {
    return value === null ? undefined : () => void facts.confirm('term', term.id, field, value);
  }

  function fields(): FactField[] {
    const { target, termKind, forms, note } = term;
    return [
      { name: 'target', label: t('Translation'), value: target, input: 'text', language },
      { name: 'termKind', label: fieldText('termKind'), value: termKind, input: 'kind' },
      { name: 'bearers', label: fieldText('bearers'), value: bearers, input: 'bearers' },
      ...formGender.options.map((gender): FactField => {
        const name = `forms.${gender}`;
        const value = forms[gender] ?? null;
        return { name, label: fieldText(name), value, input: 'text', language };
      }),
      { name: 'note', label: t('Note to the translator'), value: note, input: 'text' },
    ];
  }
</script>

<li
  id={factRowId(term.id)}
  data-probe="term"
  data-focus-to="{uid}-edit"
  class="border-t border-(--text-dimmed) py-2"
>
  <p id="{uid}-source" lang={sourceLanguage} data-probe="fact-source" class="whitespace-pre-wrap">
    {term.source}
  </p>
  <dl>
    <FactValue
      label={t('Translation')}
      value={term.target}
      isHuman={isHuman('target')}
      onconfirm={confirming('target', term.target)}
      {isHeld}
      missing={t('No translation yet')}
      {language}
    />
    <FactValue
      label={fieldText('termKind')}
      value={term.termKind === null ? null : termKindText(term.termKind)}
      isHuman={isHuman('termKind')}
      onconfirm={confirming('termKind', term.termKind)}
      {isHeld}
    />
    <!-- Only a word for a person is said of somebody, and can differ by the gender of that one. -->
    {#if term.termKind === 'person'}
      <FactValue
        label={fieldText('bearers')}
        value={bearerNames.length === 0 ? null : bearerNames.join(', ')}
        isHuman={isHuman('bearers')}
        onconfirm={confirming('bearers', bearers)}
        {isHeld}
        missing={t('Not said yet')}
        emptied={noCharacterText()}
      >
        {#snippet shownAs()}
          <ul>
            {#each bearers as bearer, index (bearerKey(bearer))}
              <li>
                <BearerName
                  name={bearerNames[index] ?? bearer.characterId}
                  {bearer}
                  {projectId}
                  {sourceLanguage}
                />
              </li>
            {/each}
          </ul>
        {/snippet}
      </FactValue>
      {#each formGender.options as gender (gender)}
        {@const form = term.forms[gender] ?? null}
        <FactValue
          label={fieldText(`forms.${gender}`)}
          value={form}
          isHuman={isHuman(`forms.${gender}`)}
          onconfirm={confirming(`forms.${gender}`, form)}
          {isHeld}
          {language}
        />
      {/each}
    {/if}
    <FactValue
      label={t('Note to the translator')}
      value={term.note}
      isHuman={isHuman('note')}
      onconfirm={confirming('note', term.note)}
      {isHeld}
    />
  </dl>
  <FactEditor
    {facts}
    kind="term"
    id={term.id}
    sourceid="{uid}-source"
    editid="{uid}-edit"
    {fields}
  />
</li>
