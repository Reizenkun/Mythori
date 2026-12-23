<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../lib/tools/failure-text/index.ts';
  import { handOverFocus } from '../../../lib/tools/focus/index.ts';
  import type { Choices } from '../types/choices.ts';
  import type { ServiceCard } from '../types/services.ts';
  import ModelFieldRow from './model-field-row.svelte';

  // services: null while the page has no list of them.
  let { choices, services }: { choices: Choices; services: ServiceCard[] | null } = $props();

  const list = $derived(choices.state);

  const uid = $props.id();

  // The picker's effect closes blocks when a service changes or leaves: its prop is read here too.
  // A test holds that it is read.
  handOverFocus(() => {
    void choices.state;
    void choices.stale;
    void choices.editing;
    void services;
  });
</script>

<section data-focus-to="{uid}-head">
  <h2 id="{uid}-head" tabindex="-1">{t('Models for the work')}</h2>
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
    <button type="button" onclick={() => void choices.load()}>{t('Try again')}</button>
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
        onclick={() => void choices.reread()}
      >
        {t('Try again')}
      </button>
    {/if}
    {#each list.choices as choice (choice.field)}
      <ModelFieldRow {choices} {services} {choice} />
    {/each}
  {/if}
</section>
