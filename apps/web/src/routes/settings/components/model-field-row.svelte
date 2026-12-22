<script lang="ts">
  import { t } from 'yapyak';
  import { fieldName } from '../../../lib/tools/model-fields/index.ts';
  import type { Choices, FieldChoice } from '../types/choices.ts';
  import type { ServiceCard } from '../types/services.ts';
  import ModelPicker from './model-picker.svelte';

  interface Props {
    choices: Choices;
    services: ServiceCard[] | null;
    choice: FieldChoice;
  }

  let { choices, services, choice }: Props = $props();

  const uid = $props.id();

  const service = $derived(services?.find(({ id }) => id === choice.serviceId));
  const hasServices = $derived(services !== null && services.length > 0);
  // The change of this field, null while another one or none is changed.
  const editing = $derived(choices.editing?.field === choice.field ? choices.editing : null);
  const isOpen = $derived(editing !== null);
  const isOut = $derived(choices.editing !== null && choices.editing.sending !== null);

  function toggle(): void {
    if (isOpen) {
      choices.cancel();
    } else {
      choices.open(choice.field);
    }
  }
</script>

<!-- While the change is open the focus of a control that leaves it stays inside it: the button of
  the row would close the change at the next press. -->
<div
  data-probe="model-field"
  data-value={choice.field}
  data-focus-to="{uid}-change {uid}-open {uid}-name"
>
  <h3 id="{uid}-name" tabindex="-1">{fieldName(choice.field)}</h3>
  {#if choice.modelId === null}
    <p>{t('Not chosen')}</p>
  {:else}
    <p>{choice.modelId}</p>
    {#if service !== undefined}
      <p>{service.name}</p>
    {/if}
  {/if}
  <!-- Not disabled while a choice is sent: a disabled button loses the keyboard's focus. -->
  <button
    type="button"
    id="{uid}-open"
    aria-labelledby="{uid}-name {uid}-open"
    aria-expanded={isOpen ? 'true' : 'false'}
    aria-disabled={isOut ? 'true' : undefined}
    disabled={!hasServices}
    onclick={toggle}
  >
    {choice.modelId === null ? t('Choose a model') : t('Change')}
  </button>
  <!-- In the page also while the field is not changed: a screen reader tells what changes inside a
    region, not a region that comes with its words. -->
  <div role="status" data-probe="field-status">
    {#if editing?.sending === 'save'}
      <p>{t('Saving the choice')}</p>
    {:else if editing?.sending === 'clear'}
      <p>{t('Clearing the choice')}</p>
    {:else if editing?.models?.step === 'loading'}
      <p>{t('Loading the models of the service')}</p>
    {:else if editing !== null}
      {#if editing.models?.step === 'ready' && editing.models.models.length === 0}
        <p>{t('This service has no models listed. Check the service')}</p>
      {/if}
      {#if choices.hasNoMatch}
        <p>{t('No model matches')}</p>
      {/if}
      {#if choices.isUnlisted}
        <p>{t('The chosen model is not in the list of this service')}</p>
      {/if}
    {/if}
  </div>
  {#if isOpen}
    <fieldset id="{uid}-change" tabindex="-1" aria-labelledby="{uid}-name">
      <ModelPicker {choices} services={services ?? []} />
    </fieldset>
  {/if}
</div>
