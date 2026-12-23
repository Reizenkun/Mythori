<script lang="ts">
  import type { AddressView } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';
  import { factRowId, voiceText } from '../../../../../lib/tools/fact-text/index.ts';
  import type { FactField, Facts } from '../types/facts.ts';
  import FactEditor from './fact-editor.svelte';
  import FactValue from './fact-value.svelte';

  interface Props {
    facts: Facts;
    address: AddressView;
    /** The speaker's name in the translation; null when there is none, or nobody speaks. */
    speakerName: string | null;
    sourceLanguage: string;
    /** The language of the translation. */
    language: string;
  }

  let { facts, address, speakerName, sourceLanguage, language }: Props = $props();

  const uid = $props.id();

  const voice = $derived(address.voice);

  function fields(): FactField[] {
    const { form } = address;
    return [{ name: 'form', label: t('Form of address'), value: form, input: 'text', language }];
  }
</script>

<li id={factRowId(address.id)} data-probe="address" class="border-t border-(--text-dimmed) py-2">
  {#if 'lineKind' in voice}
    <p id="{uid}-source" data-probe="fact-source">{voiceText(voice.lineKind)}</p>
  {:else}
    <p id="{uid}-source" lang={sourceLanguage} data-probe="fact-source">{voice.sourceName}</p>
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
      emptied={t('No fixed form')}
      {language}
    />
  </dl>
  <FactEditor {facts} kind="address" id={address.id} sourceid="{uid}-source" {fields} />
</li>
