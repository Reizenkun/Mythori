<script lang="ts">
  import { t } from 'yapyak';

  interface Props {
    label: string;
    /** Null when the fact has none. */
    value: string | null;
    /** A human set it, or left it empty. */
    isHuman: boolean;
    /** What stands for a value nobody has given; without it the value is then left out. */
    missing?: string;
    /** What stands for a value a human left empty. */
    emptied?: string;
    /** The language of the value, when it is a text of the translation. */
    language?: string;
  }

  let { label, value, isHuman, missing, emptied, language }: Props = $props();

  const shown = $derived(value ?? (isHuman ? (emptied ?? t('Left empty')) : missing));
</script>

{#if shown !== undefined}
  <dt>{label}</dt>
  <dd lang={value === null ? undefined : language} class="whitespace-pre-wrap">{shown}</dd>
  {#if isHuman}
    <dd data-probe="set-by" data-value="human">{t('Set by a human')}</dd>
  {:else if value !== null}
    <dd data-probe="set-by" data-value="model">{t('From a model')}</dd>
  {/if}
{/if}
