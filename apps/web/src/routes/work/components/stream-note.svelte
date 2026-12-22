<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../lib/components/technical-details.svelte';
  import type { StreamState } from '../../../lib/types/events.ts';
  import { breakDetail } from '../tools/work-text.ts';

  let { stream }: { stream: StreamState } = $props();
</script>

<!-- One region for the page's whole life: a screen reader tells what changes inside it. The details
  stay out of it, so that they are not read aloud. -->
<div role="status" data-probe="stream-status">
  {#if stream.status === 'waiting'}
    <p data-probe="stream-note">{t('Progress is not updating. Reconnecting')}</p>
  {/if}
</div>
{#if stream.status === 'waiting'}
  <TechnicalDetails detail={breakDetail(stream.reason)} isEnglish={true} />
{/if}
