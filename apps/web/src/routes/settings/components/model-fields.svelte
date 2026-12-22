<script lang="ts">
  import { tick } from 'svelte';
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import type { Choices } from '../types/choices.ts';
  import type { ServiceCard } from '../types/services.ts';
  import ModelFieldRow from './model-field-row.svelte';

  // services: null while the page has no list of them.
  let { choices, services }: { choices: Choices; services: ServiceCard[] | null } = $props();

  const list = $derived(choices.state);

  // Takes the focus when what had it leaves the page.
  let head = $state<HTMLHeadingElement>();

  function loadAgain(): void {
    head?.focus();
    void choices.load();
  }

  // Good rows take this button away, and can close an editor that had the focus.
  async function readAgain(): Promise<void> {
    if (choices.isReading) {
      return;
    }
    await choices.reread();
    await tick();
    if (choices.stale === null && isFocusLost()) {
      head?.focus();
    }
  }

  // A browser gives the focus of a removed element to the body.
  function isFocusLost(): boolean {
    const focused = document.activeElement;
    return focused === null || focused === document.body || !focused.isConnected;
  }
</script>

<h2 tabindex="-1" bind:this={head}>{t('Models for the work')}</h2>
<div role="status" data-probe="choices-status">
  {#if list.step === 'loading'}
    <p>{t('Loading the chosen models')}</p>
  {/if}
  {#if choices.stale !== null && choices.isReading}
    <p>{t('Loading the chosen models again')}</p>
  {/if}
</div>
{#if services !== null && services.length === 0}
  <p>{t('No model services yet. Add one above')}</p>
{/if}
{#if list.step === 'failed'}
  <div role="alert">
    <p>{t('The chosen models did not load')}</p>
    <p>{troubleText(list.trouble)}</p>
    <TechnicalDetails detail={troubleDetail(list.trouble)} isEnglish={true} />
  </div>
  <button type="button" onclick={loadAgain}>{t('Try again')}</button>
{:else if list.step === 'ready'}
  {#if choices.stale !== null}
    <div role="alert" data-probe="choices-stale">
      <p>{t('The list of chosen models may be out of date')}</p>
      <p>{troubleText(choices.stale)}</p>
      <TechnicalDetails detail={troubleDetail(choices.stale)} isEnglish={true} />
    </div>
    <button
      type="button"
      data-probe="choices-reread"
      aria-disabled={choices.isReading ? 'true' : undefined}
      onclick={readAgain}
    >
      {t('Try again')}
    </button>
  {/if}
  {#each list.choices as choice (choice.field)}
    <ModelFieldRow {choices} {services} {choice} />
  {/each}
{/if}
