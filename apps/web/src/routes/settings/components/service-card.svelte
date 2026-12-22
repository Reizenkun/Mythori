<script lang="ts">
  import { tick } from 'svelte';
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
  import KeyForm from './key-form.svelte';

  let { services, service }: { services: Services; service: ServiceCard } = $props();

  const uid = $props.id();

  const action = $derived(services.busy[service.id]);
  const isBusy = $derived(action !== undefined);
  const note = $derived(services.notes[service.id]);

  let isKeyOpen = $state(false);
  let keyButton = $state<HTMLButtonElement>();

  function check(): void {
    if (isBusy) {
      return;
    }
    void services.check(service.id);
  }

  function toggleKey(): void {
    if (isBusy) {
      return;
    }
    if (isKeyOpen) {
      void close();
    } else {
      isKeyOpen = true;
    }
  }

  // The focus stays where the user put it; one that left the page with the form goes to the button
  // that opened it.
  async function close(): Promise<void> {
    isKeyOpen = false;
    await tick();
    if (isFocusLost()) {
      keyButton?.focus();
    }
  }

  // A browser gives the focus of a removed element to the body.
  function isFocusLost(): boolean {
    const focused = document.activeElement;
    return focused === null || focused === document.body || !focused.isConnected;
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
  <!-- None is disabled while it works: a disabled button loses the keyboard's focus. -->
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
  <button
    type="button"
    id="{uid}-key"
    aria-labelledby="{uid}-name {uid}-key"
    aria-expanded={isKeyOpen ? 'true' : 'false'}
    aria-disabled={isBusy ? 'true' : undefined}
    bind:this={keyButton}
    onclick={toggleKey}
  >
    {service.hasKey ? t('Replace key') : t('Add key')}
  </button>
  {#if isKeyOpen}
    <KeyForm {services} {service} nameid="{uid}-name" onclose={close} />
  {/if}
</article>
