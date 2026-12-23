<script lang="ts">
  import type { AddressView } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';
  import { voiceText } from '../tools/fact-text.ts';
  import FactValue from './fact-value.svelte';

  interface Props {
    address: AddressView;
    /** The speaker's name in the translation; null when there is none, or nobody speaks. */
    speakerName: string | null;
    sourceLanguage: string;
    /** The language of the translation. */
    language: string;
  }

  let { address, speakerName, sourceLanguage, language }: Props = $props();

  const voice = $derived(address.voice);
</script>

<li data-probe="address" class="border-t border-(--text-dimmed) py-2">
  {#if 'lineKind' in voice}
    <p data-probe="fact-source">{voiceText(voice.lineKind)}</p>
  {:else}
    <p lang={sourceLanguage} data-probe="fact-source">{voice.sourceName}</p>
  {/if}
  {#if speakerName !== null}
    <p lang={language} data-probe="speaker-name">{speakerName}</p>
  {/if}
  <dl>
    <FactValue
      label={t('Form of address')}
      value={address.form}
      isHuman={address.humanFields.includes('form')}
      missing={t('Not set yet')}
      {language}
    />
  </dl>
</li>
