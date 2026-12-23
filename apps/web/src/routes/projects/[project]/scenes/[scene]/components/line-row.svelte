<script lang="ts">
  import type { LineView } from '@mythori/shared/types/project/projects-api.ts';
  import { t } from 'yapyak';
  import { handOverFocus } from '../../../../../../lib/tools/focus/index.ts';
  import { changedByText, lineRowId } from '../tools/scene-text.ts';
  import type { Scene } from '../types/scene.ts';
  import LineEditor from './line-editor.svelte';

  interface Props {
    scene: Scene;
    line: LineView;
    /** The language of the translation. */
    language: string;
  }

  let { scene, line, language }: Props = $props();

  const uid = $props.id();

  const number = $derived(line.position + 1);
  const translation = $derived(line.translation);
  const draft = $derived(scene.drafts.byLine[line.id]);
  const isOpen = $derived(draft !== undefined);

  // "Edit" gives its place to the editor, and takes it back.
  handOverFocus(() => void isOpen);
</script>

<!-- The focus comes here when the page moves to this line. -->
<li
  id={lineRowId(number)}
  tabindex="-1"
  data-focus-to="{uid}-text {uid}-edit {lineRowId(number)}"
  data-probe="line"
  data-value={number}
  class="border-t border-(--text-dimmed) py-2"
>
  <p id="{uid}-number" data-probe="line-number">{number}</p>
  {#if line.speaker !== null}
    <p data-probe="line-speaker">{line.speaker}</p>
  {/if}
  <p data-probe="line-source" class="whitespace-pre-wrap">{line.source}</p>
  {#if translation === null || translation.text === null}
    <p data-probe="line-untranslated">{t('No translation yet')}</p>
  {:else}
    <p data-probe="line-translation" lang={language} class="whitespace-pre-wrap">
      {translation.text}
    </p>
  {/if}
  {#if translation !== null}
    <p data-probe="line-changed-by" data-value={translation.lastChangedBy}>
      {changedByText(translation.lastChangedBy)}
    </p>
  {/if}
  {#if line.isClosed}
    <p data-probe="line-closed">{t('Closed for translation')}</p>
  {/if}
  {#if draft !== undefined}
    <LineEditor {scene} {draft} fieldid="{uid}-text" />
  {:else if !line.isClosed}
    <button
      type="button"
      id="{uid}-edit"
      aria-labelledby="{uid}-number {uid}-edit"
      onclick={() => scene.drafts.open(line, language)}
    >
      {t('Edit')}
    </button>
  {/if}
</li>
