<script lang="ts">
  import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
  import { t } from 'yapyak';
  import { touchedText } from '../../../../../lib/tools/fact-text/index.ts';
  import { languageName } from '../../../../../lib/tools/languages/index.ts';

  interface Props {
    row: DecisionRow;
    /** The language the character is named in. */
    language: string;
    sourceLanguage: string;
  }

  let { row, language, sourceLanguage }: Props = $props();

  const subject = $derived(row.character?.sourceName ?? row.speaker?.designation);
  const name = $derived(row.character?.name ?? null);
</script>

<li data-probe="decision" class="border-t border-(--text-dimmed) py-2">
  {#if subject !== undefined}
    <p lang={sourceLanguage} data-probe="subject">{subject}</p>
  {/if}
  {#if name !== null}
    <p lang={language} data-probe="translated-name">{name}</p>
  {/if}
  <p>{touchedText(row.lines)}</p>
  {#each row.languages as lines (lines.language)}
    <p>
      {t('{language}: {translated} translated, {byHuman} changed by a human or on his word', {
        language: languageName(lines.language),
        translated: lines.translated,
        byHuman: lines.byHuman,
      })}
    </p>
  {/each}
  {#if row.question === 'speaker_card'}
    <p data-probe="no-answer">
      {t('Mythori cannot add a character yet, so this question has no answer here.')}
    </p>
  {/if}
</li>
