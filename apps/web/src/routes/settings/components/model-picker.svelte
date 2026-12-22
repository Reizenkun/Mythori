<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import type { Choices, ModelOption } from '../types/choices.ts';
  import type { ServiceCard } from '../types/services.ts';

  let { choices, services }: { choices: Choices; services: ServiceCard[] } = $props();

  // The value of a select's first option, which picks nothing.
  const NOTHING = '';

  const editing = $derived(choices.editing);
  const models = $derived(editing?.models ?? null);
  const isSaving = $derived(editing !== null && editing.sending !== null);
  const stored = $derived.by(() => {
    const list = choices.state;
    const isReady = list.step === 'ready';
    return isReady ? list.choices.find(({ field }) => field === editing?.field) : undefined;
  });
  const hasStoredModel = $derived(stored !== undefined && stored.modelId !== null);
  // A select whose value is none of its options has no words in it: a service or a model that is
  // not there leaves the first option.
  const shownService = $derived(services.find(({ id }) => id === editing?.serviceId));
  const shownModel = $derived(choices.shownModels.find(({ id }) => id === editing?.modelId));

  function idOf(value: string): string | null {
    return value === NOTHING ? null : value;
  }

  function optionText({ id, name }: ModelOption): string {
    return name === null ? id : `${name} (${id})`;
  }
</script>

{#if editing !== null}
  <label>
    {t('Service')}
    <select
      value={shownService?.id ?? NOTHING}
      disabled={isSaving}
      onchange={(event) => choices.pickService(idOf(event.currentTarget.value))}
    >
      <option value={NOTHING}>{t('Choose a service')}</option>
      {#each services as service (service.id)}
        <option value={service.id}>{service.name}</option>
      {/each}
    </select>
  </label>
  {#if models?.step === 'ready' && models.models.length > 0}
    <label>
      {t('Find a model')}
      <input
        type="text"
        value={editing.filter}
        readonly={isSaving}
        oninput={(event) => choices.filter(event.currentTarget.value)}
      >
    </label>
  {/if}
  <label>
    {t('Model')}
    <select
      value={shownModel?.id ?? NOTHING}
      disabled={isSaving}
      onchange={(event) => choices.pickModel(idOf(event.currentTarget.value))}
    >
      <option value={NOTHING}>{t('Choose a model')}</option>
      {#each choices.shownModels as model (model.id)}
        <option value={model.id}>{optionText(model)}</option>
      {/each}
    </select>
  </label>
  <div role="status">
    {#if isSaving}
      <p>{t('Saving the choice')}</p>
    {:else if models?.step === 'loading'}
      <p>{t('Loading the models of the service')}</p>
    {/if}
  </div>
  {#if models?.step === 'failed'}
    <div role="alert">
      <p>{t('The models of the service did not load')}</p>
      <p>{troubleText(models.trouble)}</p>
      <TechnicalDetails detail={troubleDetail(models.trouble)} isEnglish={true} />
    </div>
    <button type="button" disabled={isSaving} onclick={() => choices.reloadModels()}>
      {t('Try again')}
    </button>
  {:else if models?.step === 'ready' && models.models.length === 0}
    <p>{t('This service has no models listed. Check the service')}</p>
  {/if}
  {#if choices.hasNoMatch}
    <p>{t('No model matches')}</p>
  {/if}
  {#if choices.isUnlisted}
    <p>{t('The chosen model is not in the list of this service')}</p>
  {/if}
  {#if editing.trouble !== null}
    <div role="alert">
      <p>
        {editing.trouble.trouble.status === 'refused'
          ? t('The choice was not saved')
          : t('The answer did not come. Save again')}
      </p>
      <p>{troubleText(editing.trouble.trouble)}</p>
      <TechnicalDetails detail={troubleDetail(editing.trouble.trouble)} isEnglish={true} />
    </div>
  {/if}
  <button type="button" disabled={!choices.canSave} onclick={() => choices.save()}>
    {t('Save')}
  </button>
  <button type="button" disabled={isSaving} onclick={() => choices.cancel()}>{t('Cancel')}</button>
  {#if hasStoredModel}
    <button type="button" disabled={isSaving} onclick={() => choices.clear()}>
      {t('Clear the choice')}
    </button>
  {/if}
{/if}
