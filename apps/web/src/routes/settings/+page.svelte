<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from 'yapyak';
  import PageLinks from '../../lib/components/page-links.svelte';
  import ServiceList from './components/service-list.svelte';
  import { windowServiceDoors } from './tools/service-doors.ts';
  import { createServices } from './tools/services.svelte.ts';

  const services = createServices(windowServiceDoors());

  onMount(() => {
    void services.load();
    return () => services.stop();
  });
</script>

<main>
  <PageLinks current="settings" />
  <h1>{t('Settings')}</h1>
  <section>
    <h2>{t('Model services')}</h2>
    <ServiceList {services} />
  </section>
</main>
