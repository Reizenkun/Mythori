<script lang="ts">
  import type { Snippet } from 'svelte';
  import LanguageSelect from '../lib/components/language-select.svelte';
  import { applyStoredLanguage } from '../lib/tools/languages/index.ts';
  import '../app.css';

  let { children }: { children: Snippet } = $props();

  applyStoredLanguage();
</script>

<LanguageSelect />
{@render children()}
