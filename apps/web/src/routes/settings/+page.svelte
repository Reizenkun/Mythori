<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from 'yapyak';
  import PageLinks from '../../lib/components/page-links.svelte';
  import ModelFields from './components/model-fields.svelte';
  import ServiceList from './components/service-list.svelte';
  import { windowChoiceDoors } from './tools/choice-doors.ts';
  import { createChoices } from './tools/choices.svelte.ts';
  import { windowServiceDoors } from './tools/service-doors.ts';
  import { createServices } from './tools/services.svelte.ts';

  const services = createServices(windowServiceDoors());
  const choices = createChoices(windowChoiceDoors());
  const known = $derived(services.list.step === 'ready' ? services.list.services : null);

  onMount(() => {
    void services.load();
    void choices.load();
    return () => {
      services.stop();
      choices.stop();
    };
  });
</script>

<svelte:head><title>{t('Mythori settings')}</title></svelte:head>

<main>
  <PageLinks current="settings" />
  <h1>{t('Settings')}</h1>
  <section>
    <ServiceList {services} />
  </section>
  <section>
    <h2>{t('Models for the work')}</h2>
    <ModelFields {choices} services={known} />
  </section>
</main>
