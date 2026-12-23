<script lang="ts">
  import type { ChangeLine } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';

  interface Props {
    line: ChangeLine;
    sourceLanguage: string;
    /** The language of the translation. */
    language: string;
  }

  let { line, sourceLanguage, language }: Props = $props();
</script>

<li data-probe="line" class="border-t border-(--text-dimmed) py-2">
  <p>{line.position + 1}</p>
  {#if line.speaker !== null}
    <p lang={sourceLanguage}>{line.speaker}</p>
  {/if}
  <p lang={sourceLanguage} class="whitespace-pre-wrap">{line.source}</p>
  {#if line.text === null}
    <p>{t('No translation yet')}</p>
  {:else}
    <p lang={language} class="whitespace-pre-wrap">{line.text}</p>
  {/if}
  {#if line.isWaiting}
    <p data-probe="line-waiting">{t('Translated by the earlier facts')}</p>
    {#if line.lastChangedBy !== 'model'}
      <p data-probe="line-kept">{t('A new translation of the scene keeps this line')}</p>
    {/if}
  {/if}
</li>
