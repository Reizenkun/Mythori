<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { t } from 'yapyak';
  import { hasShell } from '../../lib/tools/shell/index.ts';
  import { createSetup, withoutAsciiBlanks } from '../tools/setup.svelte.ts';
  import { windowDoors } from '../tools/setup-doors.ts';
  import { noteDetail, noteText, troubleDetail, troubleText } from '../tools/setup-text.ts';

  let { children }: { children: Snippet } = $props();

  // The data folder is the desktop program's: a page in a browser has none to ask for.
  const isAsked = hasShell();
  const setup = createSetup(windowDoors());
  const shown = $derived(setup.state);

  onMount(() => {
    if (isAsked) {
      setup.start();
    }
    return setup.stop;
  });

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    setup.choose();
  }
</script>

{#snippet problem(words: string, detail: string | null)}
  <p role="alert" data-probe="setup-note">{words}</p>
  {#if detail !== null}
    <dl>
      <dt>{t('Technical details')}</dt>
      <dd data-probe="setup-detail">{detail}</dd>
    </dl>
  {/if}
{/snippet}

{#if !isAsked || shown.step === 'ready'}
  {@render children()}
{:else}
  <section data-probe="setup" data-step={shown.step}>
    {#if shown.step === 'loading'}
      <p data-probe="setup-status">{t('Checking the data folder')}</p>
    {:else if shown.step === 'asking'}
      {#if shown.note !== null}
        {@render problem(noteText(shown.note), noteDetail(shown.note))}
      {/if}
      <form onsubmit={submit}>
        <label>
          {t('Folder for your data')}
          <input
            type="text"
            data-probe="setup-folder"
            value={shown.text}
            disabled={shown.isSending}
            oninput={(event) => setup.edit(event.currentTarget.value)}
          >
        </label>
        <button
          type="submit"
          data-probe="setup-choose"
          disabled={shown.isSending || withoutAsciiBlanks(shown.text) === ''}
        >
          {t('Use this folder')}
        </button>
      </form>
    {:else if shown.step === 'opening'}
      <p data-probe="setup-status">{t('Opening the data folder')}</p>
      <p data-probe="setup-path">{shown.folder}</p>
    {:else if shown.step === 'slow'}
      <p data-probe="setup-status">{t('Opening takes longer than usual')}</p>
      <p data-probe="setup-path">{shown.folder}</p>
      <button type="button" data-probe="setup-retry" onclick={setup.start}>
        {t('Check again')}
      </button>
    {:else}
      {@render problem(troubleText(shown.trouble), troubleDetail(shown.trouble))}
      <button type="button" data-probe="setup-retry" onclick={setup.start}>
        {t('Try again')}
      </button>
    {/if}
  </section>
{/if}
