<script lang="ts">
  import type { TermView } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';
  import { termKindText } from '../tools/fact-text.ts';
  import FactValue from './fact-value.svelte';

  interface Props {
    term: TermView;
    sourceLanguage: string;
    /** The language of the translation. */
    language: string;
  }

  let { term, sourceLanguage, language }: Props = $props();
</script>

<li data-probe="term" class="border-t border-(--text-dimmed) py-2">
  <p lang={sourceLanguage} data-probe="fact-source" class="whitespace-pre-wrap">{term.source}</p>
  {#if term.termKind !== null}
    <p data-probe="term-kind">{termKindText(term.termKind)}</p>
  {/if}
  <dl>
    <FactValue
      label={t('Translation')}
      value={term.target}
      isHuman={term.humanFields.includes('target')}
      missing={t('No translation yet')}
      {language}
    />
    <FactValue
      label={t('Note to the translator')}
      value={term.note}
      isHuman={term.humanFields.includes('note')}
    />
  </dl>
</li>
