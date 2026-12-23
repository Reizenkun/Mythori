<script lang="ts">
  import type { TermView } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';
  import { factRowId } from '../../../../../lib/tools/fact-text/index.ts';
  import { termKindText } from '../tools/fact-text.ts';
  import type { FactField, Facts } from '../types/facts.ts';
  import FactEditor from './fact-editor.svelte';
  import FactValue from './fact-value.svelte';

  interface Props {
    facts: Facts;
    term: TermView;
    sourceLanguage: string;
    /** The language of the translation. */
    language: string;
  }

  let { facts, term, sourceLanguage, language }: Props = $props();

  const uid = $props.id();

  function fields(): FactField[] {
    const { target, note } = term;
    return [
      { name: 'target', label: t('Translation'), value: target, input: 'text', language },
      { name: 'note', label: t('Note to the translator'), value: note, input: 'text' },
    ];
  }
</script>

<li id={factRowId(term.id)} data-probe="term" class="border-t border-(--text-dimmed) py-2">
  <p id="{uid}-source" lang={sourceLanguage} data-probe="fact-source" class="whitespace-pre-wrap">
    {term.source}
  </p>
  <dl>
    <FactValue
      label={t('Translation')}
      value={term.target}
      isHuman={term.humanFields.includes('target')}
      missing={t('No translation yet')}
      {language}
    />
    <FactValue
      label={t('Kind')}
      value={term.termKind === null ? null : termKindText(term.termKind)}
      isHuman={term.humanFields.includes('termKind')}
    />
    <FactValue
      label={t('Note to the translator')}
      value={term.note}
      isHuman={term.humanFields.includes('note')}
    />
  </dl>
  <FactEditor {facts} kind="term" id={term.id} sourceid="{uid}-source" {fields} />
</li>
