<script lang="ts">
  import { t } from 'yapyak';
  import {
    afterText,
    cardsIn,
    factRowId,
    fieldText,
    valueText,
    voiceText,
  } from '../../../../../../../lib/tools/fact-text/index.ts';
  import type {
    CardNames,
    ChangedFact,
    ChangedField,
  } from '../../../../../../../lib/types/facts.ts';

  interface Props {
    fact: ChangedFact;
    names: CardNames;
    projectId: string;
    sourceLanguage: string;
  }

  let { fact, names, projectId, sourceLanguage }: Props = $props();

  const href = $derived(
    fact.sceneId === null
      ? `/projects/${projectId}/facts#${factRowId(fact.factId)}`
      : `/projects/${projectId}/scenes/${fact.sceneId}`,
  );

  // Characters are named as the original names them; a word of the program's own is of neither.
  function languageOf({ name, language }: ChangedField, value: unknown): string | undefined {
    const cards = cardsIn(name, value);
    if (value === null || cards?.length === 0) {
      return undefined;
    }
    return cards === null ? language : sourceLanguage;
  }
</script>

<section data-probe="changed-fact">
  <h2>
    <a {href}>
      {#if typeof fact.label === 'string'}
        <span lang={sourceLanguage}>{fact.label}</span>
      {:else}
        {voiceText(fact.label.lineKind)}
      {/if}
    </a>
  </h2>
  {#each fact.fields as field (field.name)}
    {@const { name, before, after } = field}
    <h3>{fieldText(name)}</h3>
    <dl>
      <dt>{t('Before')}</dt>
      <dd lang={languageOf(field, before)} class="whitespace-pre-wrap">
        {valueText(name, before, names)}
      </dd>
      <dt>{t('After')}</dt>
      <dd lang={languageOf(field, after)} class="whitespace-pre-wrap">
        {afterText(name, after, names)}
      </dd>
    </dl>
  {/each}
</section>
