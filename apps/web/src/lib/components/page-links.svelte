<script lang="ts">
  import { t } from 'yapyak';

  let { current }: { current: 'work' | 'settings' } = $props();
</script>

<nav aria-label={t('Sections')}>
  <a href="/work" aria-current={current === 'work' ? 'page' : undefined}>{t('Work progress')}</a>
  <a href="/settings" aria-current={current === 'settings' ? 'page' : undefined}>
    {t('Settings')}
  </a>
</nav>
