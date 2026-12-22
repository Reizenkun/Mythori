<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import type { Services } from '../types/services.ts';
  import ServiceCard from './service-card.svelte';
  import ServiceForm from './service-form.svelte';

  let { services }: { services: Services } = $props();

  const list = $derived(services.list);
</script>

<!-- One region for the section's whole life: a screen reader tells what changes inside it, not a
  region that comes with its words. -->
<div role="status" data-probe="services-status">
  {#if list.step === 'loading'}
    <p>{t('Loading the model services')}</p>
  {/if}
</div>
{#if services.isGone}
  <p role="status" data-probe="service-gone">{t('This service is no longer there')}</p>
{/if}
{#if list.step === 'failed'}
  <div role="alert">
    <p>{t('The model services did not load')}</p>
    <p>{troubleText(list.trouble)}</p>
    <TechnicalDetails detail={troubleDetail(list.trouble)} isEnglish={true} />
  </div>
  <button type="button" onclick={() => services.load()}>{t('Try again')}</button>
{:else if list.step === 'ready'}
  {#each list.services as service (service.id)}
    <ServiceCard {services} {service} />
  {:else}
    <p>{t('No model services yet')}</p>
  {/each}
  <ServiceForm {services} />
{/if}
