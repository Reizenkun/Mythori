<script lang="ts">
  import type { CharacterView } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';
  import { factRowId, genderText } from '../../../../../lib/tools/fact-text/index.ts';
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

  function isHuman(field: keyof CharacterView): boolean {
    return character.humanFields.includes(field);
  }

  function fields(): FactField[] {
    const { name, gender, manner, note, description } = character;
    return [
      { name: 'name', label: t('Name'), value: name, input: 'line', language },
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
      missing={t('No translation yet')}
      {language}
    />
    <FactValue
      label={t('Gender')}
      value={character.gender === null ? null : genderText(character.gender)}
      isHuman={isHuman('gender')}
      missing={t('Not known')}
    />
    <FactValue label={t('Manner of speech')} value={character.manner} isHuman={isHuman('manner')} />
    <FactValue
      label={t('Note to the translator')}
      value={character.note}
      isHuman={isHuman('note')}
    />
    <FactValue
      label={t('Description')}
      value={character.description}
      isHuman={isHuman('description')}
    />
  </dl>
  <FactEditor {facts} kind="character" id={character.id} sourceid="{uid}-source" {fields} />
</li>
