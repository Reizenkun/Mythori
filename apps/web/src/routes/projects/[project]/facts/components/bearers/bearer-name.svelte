<script lang="ts">
  import type { Bearer } from '@mythori/shared/types/project/facts.ts';
  import { t } from 'yapyak';

  interface Props {
    /** The character's name in the original. */
    name: string;
    bearer: Bearer;
    projectId: string;
    sourceLanguage: string;
  }

  let { name, bearer, projectId, sourceLanguage }: Props = $props();

  const scenes = $derived(`/projects/${projectId}/scenes`);
</script>

<span lang={sourceLanguage}>{name}</span>
{#if bearer.firstSceneId !== undefined}
  <span data-probe="bearer-stretch">
    <a href="{scenes}/{bearer.firstSceneId}">{t('from its first scene')}</a>
    <a href="{scenes}/{bearer.lastSceneId}">{t('to its last scene')}</a>
  </span>
{/if}
