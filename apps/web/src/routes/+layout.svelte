<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import BackendState from '../lib/components/backend-state.svelte';
  import LanguageSelect from '../lib/components/language-select.svelte';
  import { applyStoredLanguage } from '../lib/tools/languages/index.ts';
  import { followBackend, NO_RESTARTS, trackRestarts } from '../lib/tools/shell/index.ts';
  import type { BackendWatch } from '../lib/types/shell.ts';
  import FirstRun from './components/first-run.svelte';
  import '../app.css';

  let { children }: { children: Snippet } = $props();

  let watch = $state.raw<BackendWatch | null>(null);
  let track = $state.raw(NO_RESTARTS);

  applyStoredLanguage();

  onMount(() => {
    const follower = followBackend((next) => {
      watch = next;
      track = trackRestarts(track, next);
    });
    return follower.stop;
  });
</script>

<LanguageSelect />
<BackendState {watch} />
<!-- What the page holds came from the backend that stopped. After a restart the page is made anew, so
  what its components ask is asked again; a load function is not run again. -->
{#key track.restarts}
  <FirstRun {children} />
{/key}
