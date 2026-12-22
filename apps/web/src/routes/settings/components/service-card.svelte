<script lang="ts">
  import { t } from 'yapyak';
  import { kindName, statusText, unprotectedText } from '../tools/service-text.ts';
  import type { ServiceCard, Services } from '../types/services.ts';

  let { service }: { services: Services; service: ServiceCard } = $props();
</script>

<article>
  <h3>{service.name}</h3>
  <p>{kindName(service.kind)}</p>
  {#if service.baseUrl !== null}
    <p>{service.baseUrl}</p>
  {/if}
  {#if service.isPlainHttpOutside}
    <p>{unprotectedText()}</p>
  {/if}
  <p data-probe="service-status" data-value={service.status}>{statusText(service)}</p>
  <p data-probe="service-key" data-value={service.hasKey ? 'saved' : 'none'}>
    {service.hasKey ? t('Key saved') : t('No key')}
  </p>
</article>
