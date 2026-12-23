<script lang="ts">
  import type { CharacterView } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';
  import {
    factRowId,
    fieldText,
    genderText,
    valueText,
  } from '../../../../../lib/tools/fact-text/index.ts';
  import type { FactField, Facts } from '../types/facts.ts';
  import FactEditor from './fact-editor.svelte';
  import FactValue from './fact-value.svelte';

  interface Props {
    facts: Facts;
    character: CharacterView;
    sourceLanguage: string;
    /** The language of the translation. */
    language: string;
  }

  let { facts, character, sourceLanguage, language }: Props = $props();

  const uid = $props.id();

  const isHeld = $derived(facts.form !== null || facts.confirmation?.note === null);

  function isHuman(field: keyof CharacterView): boolean {
    return character.humanFields.includes(field);
  }

  // What the button beside a value does. An empty value has no button.
  function confirming(
    field: 'name' | 'isRole' | 'gender' | 'manner' | 'note' | 'description',
  ): (() => void) | undefined {
    const value = character[field];
    return value === null
      ? undefined
      : () => void facts.confirm('character', character.id, field, value);
  }

  function fields(): FactField[] {
    const { name, isRole, gender, manner, note, description } = character;
    return [
      { name: 'name', label: t('Name'), value: name, input: 'line', language },
      { name: 'isRole', label: fieldText('isRole'), value: isRole, input: 'role' },
      { name: 'gender', label: t('Gender'), value: gender, input: 'gender' },
      { name: 'manner', label: t('Manner of speech'), value: manner, input: 'text' },
      { name: 'note', label: t('Note to the translator'), value: note, input: 'text' },
      { name: 'description', label: t('Description'), value: description, input: 'text' },
    ];
  }
</script>

<li
  id={factRowId(character.id)}
  data-probe="character"
  data-focus-to="{uid}-edit"
  class="border-t border-(--text-dimmed) py-2"
>
  <p id="{uid}-source" lang={sourceLanguage} data-probe="fact-source">{character.sourceName}</p>
  {#if character.aliases.length > 0}
    <p data-probe="character-aliases">
      {t('Other names in the original: {names}', { names: character.aliases.join(', ') })}
    </p>
  {/if}
  {#if !character.isSpeaker}
    <p data-probe="character-silent">{t('Speaks no line')}</p>
  {/if}
  <dl>
    <FactValue
      label={t('Name')}
      value={character.name}
      isHuman={isHuman('name')}
      onconfirm={confirming('name')}
      {isHeld}
      missing={t('No translation yet')}
      {language}
    />
    <!-- That a card is of one person goes without saying, unless a human said it. -->
    {#if character.isRole || isHuman('isRole')}
      <FactValue
        label={fieldText('isRole')}
        value={valueText('isRole', character.isRole)}
        isHuman={isHuman('isRole')}
        onconfirm={confirming('isRole')}
        {isHeld}
      />
    {/if}
    <!-- A role has no gender: "Not known" would ask for one. -->
    {#if !character.isRole}
      <FactValue
        label={t('Gender')}
        value={character.gender === null ? null : genderText(character.gender)}
        isHuman={isHuman('gender')}
        onconfirm={confirming('gender')}
        {isHeld}
        missing={t('Not known')}
      />
    {/if}
    <FactValue
      label={t('Manner of speech')}
      value={character.manner}
      isHuman={isHuman('manner')}
      onconfirm={confirming('manner')}
      {isHeld}
    />
    <FactValue
      label={t('Note to the translator')}
      value={character.note}
      isHuman={isHuman('note')}
      onconfirm={confirming('note')}
      {isHeld}
    />
    <FactValue
      label={t('Description')}
      value={character.description}
      isHuman={isHuman('description')}
      onconfirm={confirming('description')}
      {isHeld}
    />
  </dl>
  <FactEditor
    {facts}
    kind="character"
    id={character.id}
    sourceid="{uid}-source"
    editid="{uid}-edit"
    {fields}
  />
</li>
