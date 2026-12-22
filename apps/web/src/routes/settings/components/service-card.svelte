<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import { handOverFocus } from '../../../lib/tools/focus/index.ts';
  import { fieldName } from '../../../lib/tools/model-fields/index.ts';
  import {
    busyText,
    kindName,
    noteTitle,
    statusText,
    unprotectedText,
  } from '../tools/service-text.ts';
  import type { ServiceCard, Services } from '../types/services.ts';
  import KeyForm from './key-form.svelte';

  interface Props {
    services: Services;
    service: ServiceCard;
  }

  let { services, service }: Props = $props();

  const uid = $props.id();

  const action = $derived(services.busy[service.id]);
  const isBusy = $derived(action !== undefined);
  const note = $derived(services.notes[service.id]);

  // The block that is open under the buttons: one at a time.
  let block = $state<'key' | 'question' | null>(null);

  handOverFocus(() => void block);

  function check(): void {
    if (isBusy) {
      return;
    }
    void services.check(service.id);
  }

  function toggle(pressed: 'key' | 'question'): void {
    if (isBusy) {
      return;
    }
    if (block === pressed) {
      close();
    } else {
      block = pressed;
    }
  }

  function close(): void {
    block = null;
  }

  function cancel(): void {
    if (isBusy) {
      return;
    }
    close();
  }

  function remove(): void {
    if (isBusy) {
      return;
    }
    close();
    void services.remove(service.id);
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
      {:else if note.kind === 'in_use' && note.fields.length > 0}
        <ul>
          <!-- Without a key: nothing keeps the backend from naming a field twice. -->
          {#each note.fields as field}
            <li>{fieldName(field)}</li>
          {/each}
        </ul>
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
    aria-expanded={block === 'key' ? 'true' : 'false'}
    aria-disabled={isBusy ? 'true' : undefined}
    onclick={() => toggle('key')}
  >
    {service.hasKey ? t('Replace key') : t('Add key')}
  </button>
  <button
    type="button"
    id="{uid}-delete"
    aria-labelledby="{uid}-name {uid}-delete"
    aria-expanded={block === 'question' ? 'true' : 'false'}
    aria-disabled={isBusy ? 'true' : undefined}
    onclick={() => toggle('question')}
  >
    {t('Delete')}
  </button>
  {#if block === 'key'}
    <KeyForm {services} {service} nameid="{uid}-name" openerid="{uid}-key" onclose={close} />
  {:else if block === 'question'}
    <fieldset aria-labelledby="{uid}-name {uid}-question" data-focus-to="{uid}-delete">
      <p id="{uid}-question" data-probe="delete-question">
        {service.hasKey ? t('Delete this service and its key?') : t('Delete this service?')}
      </p>
      <button
        type="button"
        data-probe="delete-confirm"
        aria-disabled={isBusy ? 'true' : undefined}
        onclick={remove}
      >
        {t('Delete')}
      </button>
      <button type="button" aria-disabled={isBusy ? 'true' : undefined} onclick={cancel}>
        {t('Cancel')}
      </button>
    </fieldset>
  {/if}
</article>
