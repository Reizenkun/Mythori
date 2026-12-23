<script lang="ts">
  import { t } from 'yapyak';

  // isEnglish: the detail is the program's own words or a code, not a name or a path of the user's.
  let { detail, isEnglish }: { detail: string | null; isEnglish: boolean } = $props();
</script>

{#if detail !== null && detail.trim() !== ''}
  <details data-probe="technical-details">
    <summary>{t('Technical details')}</summary>
    <p data-probe="technical-detail" lang={isEnglish ? 'en' : undefined}>{detail}</p>
  </details>
{/if}
