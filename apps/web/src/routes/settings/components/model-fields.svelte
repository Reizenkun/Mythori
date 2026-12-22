<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import type { Choices } from '../types/choices.ts';
  import type { ServiceCard } from '../types/services.ts';
  import ModelFieldRow from './model-field-row.svelte';

  // services: null while the page has no list of them.
  let { choices, services }: { choices: Choices; services: ServiceCard[] | null } = $props();

  const list = $derived(choices.state);
</script>

<div role="status">
  {#if list.step === 'loading'}
    <p>{t('Loading the chosen models')}</p>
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
  <button type="button" onclick={() => choices.load()}>{t('Try again')}</button>
{:else if list.step === 'ready'}
  {#each list.choices as choice (choice.field)}
    <ModelFieldRow {choices} {services} {choice} />
  {/each}
{/if}
