<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { t } from 'yapyak';
  import { handOverFocus, PAGE_HEAD } from '../../lib/tools/focus/index.ts';
  import { hasShell } from '../../lib/tools/shell/index.ts';
  import { createSetup, withoutAsciiBlanks } from '../tools/setup.svelte.ts';
  import { windowDoors } from '../tools/setup-doors.ts';
  import { noteDetail, noteText, troubleDetail, troubleText } from '../tools/setup-text.ts';

  let { children }: { children: Snippet } = $props();

  // The data folder is the desktop program's: a page in a browser has none to ask for.
  const isAsked = hasShell();
  const setup = createSetup(windowDoors());
  const shown = $derived(setup.state);

  // Every step shows other controls.
  handOverFocus(() => void setup.state);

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

<!-- isPath: the detail is a folder of the user's, in no language of its own. -->
{#snippet problem(words: string, detail: string | null, isPath: boolean)}
  <p role="alert" data-probe="setup-note">{words}</p>
  {#if detail !== null}
    <dl>
      <dt>{t('Technical details')}</dt>
      <dd data-probe="setup-detail" lang={isPath ? undefined : 'en'}>{detail}</dd>
    </dl>
  {/if}
{/snippet}

{#if !isAsked || shown.step === 'ready'}
  {@render children()}
{:else}
  <section data-probe="setup" data-step={shown.step} data-focus-to={PAGE_HEAD}>
    <h1 id={PAGE_HEAD} tabindex="-1">{t('Data folder')}</h1>
    <!-- One region for every state: a screen reader tells what changes inside it, not a region that
      comes with its words. -->
    <div role="status">
      {#if shown.step === 'loading'}
        <p data-probe="setup-status">{t('Checking the data folder')}</p>
      {:else if shown.step === 'asking' && shown.isSending}
        <p data-probe="setup-status">{t('Checking this folder')}</p>
      {:else if shown.step === 'opening'}
        <p data-probe="setup-status">{t('Opening the data folder')}</p>
      {:else if shown.step === 'slow'}
        <p data-probe="setup-status">{t('Opening takes longer than usual')}</p>
      {/if}
    </div>
    {#if shown.step === 'asking'}
      {#if shown.note !== null}
        {@render problem(
          noteText(shown.note),
          noteDetail(shown.note),
          shown.note.kind === 'earlier_missing',
        )}
      {/if}
      <form onsubmit={submit}>
        <label>
          {t('Folder for your data')}
          <input
            type="text"
            data-probe="setup-folder"
            value={shown.text}
            readonly={shown.isSending}
            oninput={(event) => setup.edit(event.currentTarget.value)}
          >
        </label>
        <!-- Not disabled while the folder is checked: a disabled button loses the keyboard's focus. -->
        <button
          type="submit"
          data-probe="setup-choose"
          aria-disabled={shown.isSending ? 'true' : undefined}
          disabled={withoutAsciiBlanks(shown.text) === ''}
        >
          {t('Use this folder')}
        </button>
      </form>
    {:else if shown.step === 'opening'}
      <p data-probe="setup-path">{shown.folder}</p>
    {:else if shown.step === 'slow'}
      <p data-probe="setup-path">{shown.folder}</p>
      <button type="button" data-probe="setup-retry" onclick={setup.start}>
        {t('Check again')}
      </button>
    {:else if shown.step === 'stuck'}
      {@render problem(troubleText(shown.trouble), troubleDetail(shown.trouble), false)}
      <button type="button" data-probe="setup-retry" onclick={setup.start}>
        {t('Try again')}
      </button>
    {/if}
  </section>
{/if}
