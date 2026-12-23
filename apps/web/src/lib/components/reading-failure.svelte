<script lang="ts">
  import { t } from 'yapyak';
  import { troubleDetail, troubleText } from '../tools/failure-text/index.ts';
  import type { Trouble } from '../types/trouble.ts';
  import TechnicalDetails from './technical-details.svelte';

  interface Props {
    /** What was not read. */
    words: string;
    /** Why; null when the words say it all. */
    trouble: Trouble | null;
    /** A new try is out. */
    isOut: boolean;
    onretry: () => void;
  }

  let { words, trouble, isOut, onretry }: Props = $props();
</script>

<div role="alert" data-probe="reading-failure">
  <p>{words}</p>
  {#if trouble !== null}
    <p>{troubleText(trouble)}</p>
    <TechnicalDetails detail={troubleDetail(trouble)} isEnglish={true} />
  {/if}
</div>
<!-- Never disabled: a disabled button would drop the focus while the new try is out. -->
<button
  type="button"
  data-probe="read-again"
  aria-disabled={isOut ? 'true' : undefined}
  onclick={onretry}
>
  {t('Try again')}
</button>
