<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import { handOverFocus } from '../../../lib/tools/focus/index.ts';
  import type { Services } from '../types/services.ts';
  import ServiceCard from './service-card.svelte';
  import ServiceForm from './service-form.svelte';

  let { services }: { services: Services } = $props();

  const list = $derived(services.list);

  const uid = $props.id();

  handOverFocus(() => {
    void services.list;
    void services.stale;
    void services.notes;
  });
</script>

<section data-focus-to="{uid}-head">
  <h2 id="{uid}-head" tabindex="-1">{t('Model services')}</h2>
  <!-- One region for the section's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status" data-probe="services-status">
    {#if list.step === 'loading'}
      <p>{t('Loading the model services')}</p>
    {/if}
    {#if services.stale !== null && services.isReading}
      <p>{t('Loading the list again')}</p>
    {/if}
    <!-- Without a key: two services may have one name. -->
    {#each services.gone as name}
      <p data-probe="service-gone">{t('The service {name} is no longer there', { name })}</p>
    {/each}
  </div>
  {#if list.step === 'failed'}
    <div role="alert">
      <p>{t('The model services did not load')}</p>
      <p>{troubleText(list.trouble)}</p>
      <TechnicalDetails detail={troubleDetail(list.trouble)} isEnglish={true} />
    </div>
    <button type="button" onclick={() => void services.load()}>{t('Try again')}</button>
  {:else if list.step === 'ready'}
    {#if services.stale !== null}
      <div role="alert" data-probe="services-stale">
        <p>{t('The list may be out of date')}</p>
        <p>{troubleText(services.stale)}</p>
        <TechnicalDetails detail={troubleDetail(services.stale)} isEnglish={true} />
      </div>
      <button
        type="button"
        data-probe="services-reread"
        aria-disabled={services.isReading ? 'true' : undefined}
        onclick={() => void services.reread()}
      >
        {t('Try again')}
      </button>
    {/if}
    {#each list.services as service (service.id)}
      <ServiceCard {services} {service} />
    {:else}
      <p>{t('No model services yet')}</p>
    {/each}
    <ServiceForm {services} />
  {/if}
</section>
