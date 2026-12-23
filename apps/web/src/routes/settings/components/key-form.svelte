<script lang="ts">
  import { t } from 'yapyak';
  import { faultText } from '../tools/service-text.ts';
  import type { KeyFault, ServiceCard, Services } from '../types/services.ts';

  interface Props {
    services: Services;
    service: ServiceCard;
    /** The id of the element that holds the service's name. */
    nameid: string;
    /** The id of the button that opened the form: it takes the focus when the form leaves. */
    openerid: string;
    onclose: () => void;
  }

  let { services, service, nameid, openerid, onclose }: Props = $props();

  // The only place of the page that holds the new key: it goes from here to the call that sends it.
  let key = $state('');
  let fault = $state.raw<KeyFault | null>(null);

  const action = $derived(services.busy[service.id]);
  const isBusy = $derived(action !== undefined);
  const isSending = $derived(action === 'key');

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (isBusy) {
      return;
    }
    fault = null;
    const outcome = await services.replaceKey(service.id, key);
    if (outcome === 'saved') {
      key = '';
      onclose();
      return;
    }
    // A failure is told by the card.
    if (outcome !== 'failed' && outcome !== 'busy') {
      fault = outcome;
    }
  }

  function cancel(): void {
    if (isSending) {
      return;
    }
    key = '';
    onclose();
  }
</script>

<form aria-labelledby={nameid} data-focus-to={openerid} onsubmit={submit}>
  <label>
    {t('New key')}
    <input
      type="password"
      autocomplete="new-password"
      spellcheck="false"
      bind:value={key}
      readonly={isSending}
    >
  </label>
  {#if fault !== null}
    <p role="alert" data-probe="fault" data-value={fault}>{faultText(fault)}</p>
  {/if}
  <!-- Not disabled while the key is sent: a disabled button loses the keyboard's focus. -->
  <button type="submit" aria-disabled={isBusy ? 'true' : undefined}>{t('Save and check')}</button>
  <button type="button" aria-disabled={isSending ? 'true' : undefined} onclick={cancel}>
    {t('Cancel')}
  </button>
</form>
