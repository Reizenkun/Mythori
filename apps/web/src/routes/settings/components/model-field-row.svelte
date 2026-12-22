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

  const service = $derived(services?.find(({ id }) => id === choice.serviceId));
  const hasServices = $derived(services !== null && services.length > 0);
  const isSaving = $derived(choices.editing !== null && choices.editing.sending !== null);
  const isOpen = $derived(choices.editing?.field === choice.field);
</script>

<div data-probe="model-field" data-value={choice.field}>
  <h3>{fieldName(choice.field)}</h3>
  {#if choice.modelId === null}
    <p>{t('Not chosen')}</p>
  {:else}
    <p>{choice.modelId}</p>
    {#if service !== undefined}
      <p>{service.name}</p>
    {/if}
  {/if}
  <button
    type="button"
    disabled={!hasServices || isSaving}
    onclick={() => choices.open(choice.field)}
  >
    {choice.modelId === null ? t('Choose a model') : t('Change')}
  </button>
  {#if isOpen}
    <ModelPicker {choices} services={services ?? []} />
  {/if}
</div>
