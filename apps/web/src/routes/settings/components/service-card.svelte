<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import {
    busyText,
    kindName,
    noteTitle,
    statusText,
    unprotectedText,
  } from '../tools/service-text.ts';
  import type { ServiceCard, Services } from '../types/services.ts';

  let { services, service }: { services: Services; service: ServiceCard } = $props();

  const action = $derived(services.busy[service.id]);
  const note = $derived(services.notes[service.id]);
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
  <div role="status">
    {#if action !== undefined}
      <p data-probe="service-busy" data-value={action}>{busyText(action)}</p>
    {/if}
  </div>
  {#if note !== undefined}
    <div role="alert" data-probe="service-note">
      <p>{noteTitle(note)}</p>
      {#if note.kind === 'trouble'}
        <p>{troubleText(note.trouble)}</p>
        <TechnicalDetails detail={troubleDetail(note.trouble)} isEnglish={true} />
      {/if}
    </div>
  {/if}
  <button
    type="button"
    data-probe="service-check"
    disabled={action !== undefined}
    onclick={() => services.check(service.id)}
  >
    {t('Check')}
  </button>
</article>
