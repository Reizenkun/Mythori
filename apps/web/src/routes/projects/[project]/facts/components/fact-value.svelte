<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from 'yapyak';

  interface Props {
    label: string;
    /** Null when the fact has none. */
    value: string | null;
    /** A human set it, or left it empty. */
    isHuman: boolean;
    /** Shows the value when more than its words is told. */
    shownAs?: Snippet;
    /** What stands for a value nobody has given; without it the value is then left out. */
    missing?: string;
    /** What stands for a value a human left empty. */
    emptied?: string;
    /** The language of the value, when it is a text of the translation. */
    language?: string;
    /** Says that a model's value is right as it stands; without it no button is shown. */
    onconfirm?: () => void;
    /** A press of the button does nothing now: a form is open, or a value is being confirmed. */
    isHeld?: boolean;
  }

  let {
    label,
    value,
    isHuman,
    shownAs,
    missing,
    emptied,
    language,
    onconfirm,
    isHeld = false,
  }: Props = $props();

  const uid = $props.id();

  const shown = $derived(value ?? (isHuman ? (emptied ?? t('Left empty')) : missing));
</script>

{#if shown !== undefined}
  <dt id="{uid}-label">{label}</dt>
  {#if value !== null && shownAs !== undefined}
    <dd>{@render shownAs()}</dd>
  {:else}
    <dd lang={value === null ? undefined : language} class="whitespace-pre-wrap">{shown}</dd>
  {/if}
  {#if isHuman}
    <dd data-probe="set-by" data-value="human">{t('Set by a human')}</dd>
  {:else if value !== null}
    <dd>
      <span data-probe="set-by" data-value="model">{t('From a model')}</span>
      {#if onconfirm !== undefined}
        <!-- Not disabled while it waits: a disabled button loses the keyboard's focus. -->
        <button
          type="button"
          id="{uid}-right"
          data-probe="confirm-value"
          aria-labelledby="{uid}-label {uid}-right"
          aria-disabled={isHeld ? 'true' : undefined}
          onclick={onconfirm}
        >
          {t('This is right')}
        </button>
      {/if}
    </dd>
  {/if}
{/if}
