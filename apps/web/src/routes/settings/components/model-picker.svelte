<script lang="ts">
  import { untrack } from 'svelte';
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import type { ChoiceAction, Choices, EditTrouble, ModelOption } from '../types/choices.ts';
  import type { ServiceCard } from '../types/services.ts';

  interface Props {
    choices: Choices;
    services: ServiceCard[];
    /** Takes the focus from a button that leaves the page with the editor. */
    onleave: () => void;
  }

  let { choices, services, onleave }: Props = $props();

  // The value of a select's first option, which picks nothing.
  const NOTHING = '';

  const editing = $derived(choices.editing);
  const models = $derived(editing?.models ?? null);
  const isOut = $derived(editing !== null && editing.sending !== null);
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

  let serviceSelect = $state<HTMLSelectElement>();

  // The editor's service as the page last showed it. A check, or a new reading of the services,
  // puts another object in its place: its models may be others then.
  let seenCard: ServiceCard | undefined;

  $effect(() => {
    // The card seen before the action is kept, so that a change meanwhile is noticed at its end.
    if (editing === null || editing.sending !== null) {
      return;
    }
    const card = shownService;
    const isGone = editing.serviceId !== null && card === undefined;
    const isRenewed = card !== undefined && card.id === seenCard?.id && card !== seenCard;
    if (isGone) {
      untrack(() => choices.dropService());
    }
    if (isRenewed) {
      untrack(() => choices.reloadModels());
    }
    seenCard = card;
  });

  function idOf(value: string): string | null {
    return value === NOTHING ? null : value;
  }

  function optionText({ id, name }: ModelOption): string {
    return name === null ? id : `${name} (${id})`;
  }

  function troubleTitle({ action, isInDoubt }: EditTrouble): string {
    if (action === 'save') {
      return isInDoubt
        ? t('The choice may not have been saved. Save again')
        : t('The choice was not saved');
    }
    return isInDoubt
      ? t('The choice may not have been cleared. Clear it again')
      : t('The choice was not cleared');
  }

  async function send(action: ChoiceAction): Promise<void> {
    if (isOut) {
      return;
    }
    await choices[action]();
    if (choices.editing === null) {
      onleave();
    }
  }

  function cancel(): void {
    if (isOut) {
      return;
    }
    choices.cancel();
    onleave();
  }

  function loadModelsAgain(): void {
    if (isOut) {
      return;
    }
    serviceSelect?.focus();
    choices.reloadModels();
  }
</script>

{#if editing !== null}
  <label>
    {t('Service')}
    <select
      value={shownService?.id ?? NOTHING}
      disabled={isOut}
      bind:this={serviceSelect}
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
        readonly={isOut}
        oninput={(event) => choices.filter(event.currentTarget.value)}
      >
    </label>
  {/if}
  <label>
    {t('Model')}
    <select
      value={shownModel?.id ?? NOTHING}
      disabled={isOut}
      onchange={(event) => choices.pickModel(idOf(event.currentTarget.value))}
    >
      <option value={NOTHING}>{t('Choose a model')}</option>
      {#each choices.shownModels as model (model.id)}
        <option value={model.id}>{optionText(model)}</option>
      {/each}
    </select>
  </label>
  <!-- No button is disabled while a choice is sent: a disabled button loses the keyboard's focus. -->
  {#if models?.step === 'failed'}
    <div role="alert">
      <p>{t('The models of the service did not load')}</p>
      <p>{troubleText(models.trouble)}</p>
      <TechnicalDetails detail={troubleDetail(models.trouble)} isEnglish={true} />
    </div>
    <button type="button" aria-disabled={isOut ? 'true' : undefined} onclick={loadModelsAgain}>
      {t('Try again')}
    </button>
  {/if}
  {#if editing.trouble !== null}
    <div role="alert">
      <p>{troubleTitle(editing.trouble)}</p>
      <p>{troubleText(editing.trouble.trouble)}</p>
      <TechnicalDetails detail={troubleDetail(editing.trouble.trouble)} isEnglish={true} />
    </div>
  {/if}
  <button
    type="button"
    aria-disabled={isOut ? 'true' : undefined}
    disabled={!choices.canSave && !isOut}
    onclick={() => send('save')}
  >
    {t('Save')}
  </button>
  <button type="button" aria-disabled={isOut ? 'true' : undefined} onclick={cancel}>
    {t('Cancel')}
  </button>
  {#if hasStoredModel}
    <button type="button" aria-disabled={isOut ? 'true' : undefined} onclick={() => send('clear')}>
      {t('Clear the choice')}
    </button>
  {/if}
{/if}
