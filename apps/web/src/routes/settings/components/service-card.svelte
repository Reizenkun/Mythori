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

  const uid = $props.id();

  const action = $derived(services.busy[service.id]);
  const isBusy = $derived(action !== undefined);
  const note = $derived(services.notes[service.id]);

  function check(): void {
    if (isBusy) {
      return;
    }
    void services.check(service.id);
  }
</script>

<article aria-labelledby="{uid}-name">
  <h3 id="{uid}-name">{service.name}</h3>
  <p>{kindName(service.kind)}</p>
  {#if service.baseUrl !== null}
    <p>{service.baseUrl}</p>
  {/if}
  {#if service.isPlainHttpOutside}
    <p>{unprotectedText()}</p>
  {/if}
  <!-- One region for the status and for what is under way: at the end of a check its words change to
    what the check found, and a screen reader tells them. -->
  <div role="status">
    {#if action !== undefined}
      <p data-probe="service-busy" data-value={action}>{busyText(action)}</p>
    {:else}
      <p data-probe="service-status" data-value={service.status}>{statusText(service)}</p>
    {/if}
  </div>
  <p data-probe="service-key" data-value={service.hasKey ? 'saved' : 'none'}>
    {service.hasKey ? t('Key saved') : t('No key')}
  </p>
  {#if note !== undefined}
    <div role="alert" data-probe="service-note">
      <p>{noteTitle(note)}</p>
      {#if note.kind === 'trouble'}
        <p>{troubleText(note.trouble)}</p>
        <TechnicalDetails detail={troubleDetail(note.trouble)} isEnglish={true} />
      {/if}
    </div>
  {/if}
  <!-- Not disabled while it works: a disabled button loses the keyboard's focus. -->
  <button
    type="button"
    id="{uid}-check"
    data-probe="service-check"
    aria-labelledby="{uid}-name {uid}-check"
    aria-disabled={isBusy ? 'true' : undefined}
    onclick={check}
  >
    {t('Check')}
  </button>
</article>
