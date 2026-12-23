<script lang="ts">
  import { t } from 'yapyak';

  let { current }: { current: 'work' | 'projects' | 'settings' } = $props();
</script>

<nav aria-label={t('Sections')}>
  <a href="/work" aria-current={current === 'work' ? 'page' : undefined}>{t('Work progress')}</a>
  <a href="/projects" aria-current={current === 'projects' ? 'page' : undefined}>{t('Projects')}</a>
  <a href="/settings" aria-current={current === 'settings' ? 'page' : undefined}>
    {t('Settings')}
  </a>
</nav>
