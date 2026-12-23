<script lang="ts">
  import type { LineView } from '@mythori/shared/types/project/projects-api.ts';
  import { t } from 'yapyak';
  import { changedByText, lineRowId } from '../tools/scene-text.ts';

  interface Props {
    line: LineView;
    /** The language of the translation. */
    language: string;
  }

  let { line, language }: Props = $props();

  const number = $derived(line.position + 1);
  const translation = $derived(line.translation);
</script>

<!-- The focus comes here when the page moves to this line. -->
<li
  id={lineRowId(number)}
  tabindex="-1"
  data-probe="line"
  data-value={number}
  class="border-t border-(--text-dimmed) py-2"
>
  <p data-probe="line-number">{number}</p>
  {#if line.speaker !== null}
    <p data-probe="line-speaker">{line.speaker}</p>
  {/if}
  <p data-probe="line-source" class="whitespace-pre-wrap">{line.source}</p>
  {#if translation === null || translation.text === null}
    <p data-probe="line-untranslated">{t('No translation yet')}</p>
  {:else}
    <p data-probe="line-translation" lang={language} class="whitespace-pre-wrap">
      {translation.text}
    </p>
  {/if}
  {#if translation !== null}
    <p data-probe="line-changed-by" data-value={translation.lastChangedBy}>
      {changedByText(translation.lastChangedBy)}
    </p>
  {/if}
  {#if line.isClosed}
    <p data-probe="line-closed">{t('Closed for translation')}</p>
  {/if}
</li>
