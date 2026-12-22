<script lang="ts">
  import { needsAddress, serviceKind } from '@mythori/shared/schemas/model-services.ts';
  import { isPlainHttpOutside } from '@mythori/shared/tools/service-address.ts';
  import type { ServiceKind } from '@mythori/shared/types/model-services.ts';
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import { addTitle, faultText, kindName, unprotectedText } from '../tools/service-text.ts';
  import type { AddOutcome, DraftFault, Services } from '../types/services.ts';

  let { services }: { services: Services } = $props();

  let kind = $state<ServiceKind>('anthropic');
  let name = $state('');
  let address = $state('');
  // The only place of the page that holds the key: it goes from here to the call that sends it.
  let key = $state('');
  let outcome = $state.raw<AddOutcome | null>(null);

  const hasAddress = $derived(needsAddress(kind));
  const faults = $derived(outcome?.kind === 'invalid' ? outcome.faults : []);
  const trouble = $derived(outcome?.kind === 'trouble' ? outcome.trouble : null);

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    outcome = null;
    outcome = await services.add({ kind, name, address, key });
    if (outcome.kind === 'added') {
      key = '';
      name = '';
      address = '';
    }
  }

  // A key is of one service: a change of the kind does not carry it to another.
  function chooseKind(event: Event & { currentTarget: HTMLSelectElement }): void {
    kind = serviceKind.parse(event.currentTarget.value);
    key = '';
  }
</script>

{#snippet faultLine(fault: DraftFault)}
  {#if faults.includes(fault)}
    <p role="alert" data-probe="fault" data-value={fault}>{faultText(fault)}</p>
  {/if}
{/snippet}

<h3>{t('New service')}</h3>
<form onsubmit={submit}>
  <label>
    {t('Kind of service')}
    <select value={kind} onchange={chooseKind} disabled={services.isAdding}>
      {#each serviceKind.options as option (option)}
        <option value={option}>{kindName(option)}</option>
      {/each}
    </select>
  </label>
  <label>
    {t('Name')}
    <input type="text" bind:value={name} readonly={services.isAdding}>
  </label>
  {@render faultLine('name')}
  {#if hasAddress}
    <label>
      {t('Address')}
      <input type="text" bind:value={address} readonly={services.isAdding}>
    </label>
    {@render faultLine('address')}
    {#if isPlainHttpOutside(address)}
      <p>{unprotectedText()}</p>
    {/if}
  {/if}
  <label>
    {t('Key')}
    <input
      type="password"
      autocomplete="new-password"
      spellcheck="false"
      bind:value={key}
      readonly={services.isAdding}
    >
  </label>
  {@render faultLine('key_missing')}
  {@render faultLine('key_form')}
  <!-- One region for the form's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status">
    {#if services.isAdding}
      <p>{t('Adding the service')}</p>
    {/if}
  </div>
  {#if trouble !== null}
    <div role="alert" data-probe="add-trouble">
      <p>{addTitle(trouble)}</p>
      <p>{troubleText(trouble)}</p>
      <TechnicalDetails detail={troubleDetail(trouble)} isEnglish={true} />
    </div>
  {/if}
  {@render faultLine('other')}
  <button type="submit" disabled={services.isAdding}>{t('Add and check')}</button>
</form>
