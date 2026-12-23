<script lang="ts">
  import { t } from 'yapyak';
  import {
    factRowId,
    fieldText,
    valueText,
    voiceText,
  } from '../../../../../../../lib/tools/fact-text/index.ts';
  import type { ChangedFact } from '../../../../../../../lib/types/facts.ts';

  interface Props {
    fact: ChangedFact;
    projectId: string;
    sourceLanguage: string;
  }

  let { fact, projectId, sourceLanguage }: Props = $props();
</script>

<section data-probe="changed-fact">
  <h2>
    <a href="/projects/{projectId}/facts#{factRowId(fact.factId)}">
      {#if typeof fact.label === 'string'}
        <span lang={sourceLanguage}>{fact.label}</span>
      {:else}
        {voiceText(fact.label.lineKind)}
      {/if}
    </a>
  </h2>
  {#each fact.fields as { name, before, after, language } (name)}
    <h3>{fieldText(name)}</h3>
    <dl>
      <dt>{t('Before')}</dt>
      <dd lang={before === null ? undefined : language} class="whitespace-pre-wrap">
        {valueText(name, before)}
      </dd>
      <dt>{t('After')}</dt>
      <dd lang={after === null ? undefined : language} class="whitespace-pre-wrap">
        {valueText(name, after)}
      </dd>
    </dl>
  {/each}
</section>
