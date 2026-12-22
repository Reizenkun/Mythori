<script lang="ts">
  import { locale } from '@yapyak/svelte';
  import { type Locale, locales, parseLocale, t } from 'yapyak';
  import { keepLanguage } from '../tools/languages/index.ts';

  // Each language under its own name, so that a reader finds his own whatever is chosen.
  const NAMES: Record<Locale, string> = {
    en: 'English',
    ko: '한국어',
    ru: 'Русский',
    'zh-Hans': '简体中文',
  };

  let isKept = $state(true);

  function choose(event: Event & { currentTarget: HTMLSelectElement }): void {
    const chosen = parseLocale(event.currentTarget.value);
    if (chosen === undefined) {
      return;
    }
    locale.current = chosen;
    isKept = keepLanguage(chosen);
  }
</script>

<label>
  {t('Interface language')}
  <select value={locale.current} onchange={choose}>
    {#each locales as code (code)}
      <option value={code} lang={code}>{NAMES[code]}</option>
    {/each}
  </select>
</label>
{#if !isKept}
  <p role="status">{t('The language will not be kept after a restart')}</p>
{/if}
