<script lang="ts">
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../../../lib/components/technical-details.svelte';
  import { troubleDetail, troubleText } from '../../../../../lib/tools/failure-text/index.ts';
  import { momentText } from '../../../../../lib/tools/moments/index.ts';
  import { checkFailureText } from '../tools/decision-text.ts';
  import type { Decisions } from '../types/decisions.ts';

  interface Props {
    decisions: Decisions;
    /** When the last check was; null while no check has read the facts as they stand. */
    checkedAt: string | null;
    /** The id of the button. */
    buttonid: string;
  }

  let { decisions, checkedAt, buttonid }: Props = $props();

  const trouble = $derived(decisions.checkTrouble);
</script>

{#if checkedAt !== null}
  <p data-probe="last-check">
    {t('Last check: {moment}', { moment: momentText(Date.parse(checkedAt)) })}
  </p>
{/if}
<!-- Not disabled while a check or an answer is out: a disabled button loses the keyboard's focus. -->
<button
  type="button"
  id={buttonid}
  data-probe="check"
  aria-disabled={decisions.isBusy ? 'true' : undefined}
  onclick={() => void decisions.check()}
>
  {checkedAt === null ? t('Check the facts') : t('Check again')}
</button>
{#if trouble !== null}
  {@const { text, isWhole } = checkFailureText(trouble)}
  <div role="alert" data-probe="check-failure">
    <p>{text}</p>
    {#if !isWhole}
      <p>{troubleText(trouble)}</p>
      <TechnicalDetails detail={troubleDetail(trouble)} isEnglish={true} />
    {/if}
  </div>
{/if}
