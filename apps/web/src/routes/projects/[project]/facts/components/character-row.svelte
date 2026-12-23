<script lang="ts">
  import type { CharacterView } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';
  import { genderText } from '../tools/fact-text.ts';
  import FactValue from './fact-value.svelte';

  interface Props {
    character: CharacterView;
    sourceLanguage: string;
    /** The language of the translation. */
    language: string;
  }

  let { character, sourceLanguage, language }: Props = $props();

  function isHuman(field: keyof CharacterView): boolean {
    return character.humanFields.includes(field);
  }
</script>

<li data-probe="character" class="border-t border-(--text-dimmed) py-2">
  <p lang={sourceLanguage} data-probe="fact-source">{character.sourceName}</p>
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
</li>
