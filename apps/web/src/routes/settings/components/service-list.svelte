<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import type { Services } from '../types/services.ts';
  import ServiceCard from './service-card.svelte';

  let { services }: { services: Services } = $props();

  const list = $derived(services.list);

  // Takes the focus when a press removes the button that had it.
  let head = $state<HTMLHeadingElement>();

  function loadAgain(): void {
    head?.focus();
    void services.load();
  }
</script>

<h2 tabindex="-1" bind:this={head}>{t('Model services')}</h2>
<!-- One region for the section's whole life: a screen reader tells what changes inside it, not a
  region that comes with its words. -->
<div role="status" data-probe="services-status">
  {#if list.step === 'loading'}
    <p>{t('Loading the model services')}</p>
  {/if}
</div>
{#if list.step === 'failed'}
  <div role="alert">
    <p>{t('The model services did not load')}</p>
    <p>{troubleText(list.trouble)}</p>
    <TechnicalDetails detail={troubleDetail(list.trouble)} isEnglish={true} />
  </div>
  <button type="button" onclick={loadAgain}>{t('Try again')}</button>
{:else if list.step === 'ready'}
  {#each list.services as service (service.id)}
    <ServiceCard {service} />
  {:else}
    <p>{t('No model services yet')}</p>
  {/each}
{/if}
