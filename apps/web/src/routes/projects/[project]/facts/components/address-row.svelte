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

  const isHeld = $derived(facts.form !== null || facts.confirmation?.note === null);

  const voice = $derived(address.voice);

  // What the button beside the form of address does. An empty one has no button.
  function confirming(): (() => void) | undefined {
    const { id, form } = address;
    return form === null ? undefined : () => void facts.confirm('address', id, 'form', form);
  }

  function fields(): FactField[] {
    const { form } = address;
    return [{ name: 'form', label: t('Form of address'), value: form, input: 'text', language }];
  }
</script>

<li
  id={factRowId(address.id)}
  data-probe="address"
  data-focus-to="{uid}-edit"
  class="border-t border-(--text-dimmed) py-2"
>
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
      onconfirm={confirming()}
      {isHeld}
      missing={t('Not set yet')}
      emptied={t('No fixed form')}
      {language}
    />
  </dl>
  <FactEditor
    {facts}
    kind="address"
    id={address.id}
    sourceid="{uid}-source"
    editid="{uid}-edit"
    {fields}
  />
</li>
