<script lang="ts">
  import { handOverFocus } from '../../tools/focus/index.ts';

  interface Shown {
    inner: boolean;
    outer: boolean;
    opener: boolean;
    late: boolean;
    isOff: boolean;
  }

  // What the page holds: the test changes it and reads where the focus went.
  const { shown }: { shown: Shown } = $props();

  handOverFocus(() => {
    void shown.inner;
    void shown.outer;
    void shown.opener;
    void shown.late;
    void shown.isOff;
  });
</script>

<main data-focus-to="page-head">
  <h1 id="page-head" tabindex="-1">Page</h1>
  <button type="button" id="free">Free</button>
  {#if shown.outer}
    <section data-focus-to="late-home outer-head">
      <h2 id="outer-head" tabindex="-1">Outer</h2>
      <button type="button" id="outer-button">Outer</button>
      {#if shown.opener}
        <button type="button" id="opener" disabled={shown.isOff}>Open</button>
      {/if}
      {#if shown.inner}
        <!-- Two blanks: an empty id between them names nothing. -->
        <div data-focus-to="opener  inner-head">
          <h3 id="inner-head" tabindex="-1">Inner</h3>
          <button type="button" id="inner-button">Inner</button>
        </div>
      {/if}
    </section>
  {/if}
  {#if shown.late}
    <p id="late-home" tabindex="-1">Late</p>
  {/if}
</main>
