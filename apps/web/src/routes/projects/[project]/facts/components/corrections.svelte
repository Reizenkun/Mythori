<script lang="ts">
  import { untrack } from 'svelte';
  import { t } from 'yapyak';
  import ReadingFailure from '../../../../../lib/components/reading-failure.svelte';
  import {
    changedFacts,
    fieldText,
    touchedText,
    voiceText,
    waitingText,
  } from '../../../../../lib/tools/fact-text/index.ts';
  import { handOverFocus } from '../../../../../lib/tools/focus/index.ts';
  import { momentText } from '../../../../../lib/tools/moments/index.ts';
  import { createReading } from '../../../../../lib/tools/reading/index.ts';
  import type { ChangedFact } from '../../../../../lib/types/facts.ts';
  import { readCorrections } from '../tools/read-corrections.ts';

  interface Props {
    projectId: string;
    /** The version of the facts on the page: with another one the corrections are read again. */
    version: number;
    sourceLanguage: string;
  }

  let { projectId, version, sourceLanguage }: Props = $props();

  const HEAD_ID = 'corrections';

  // The facts are read again also without a change: a list of the same version is still good.
  const shownVersion = $derived(version);
  const ofProject = $derived(projectId);
  const list = $derived.by(() => {
    void shownVersion;
    const asked = ofProject;
    return createReading((signal) => readCorrections(asked, signal));
  });
  const shown = $derived(list.state);

  // A good reading takes "Try again" off the page.
  handOverFocus(() => void list.state);

  $effect(() => {
    const opened = list;
    untrack(() => void opened.load());
    return () => opened.stop();
  });

  function fieldsText({ fields }: ChangedFact): string {
    return fields.map(({ name }) => fieldText(name)).join(', ');
  }
</script>

<section data-focus-to={HEAD_ID}>
  <h2 id={HEAD_ID} tabindex="-1">{t('Corrections')}</h2>
  <!-- One region for the section's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status" data-probe="corrections-status">
    {#if list.isOut}
      <p>{t('Reading the corrections')}</p>
    {/if}
  </div>
  {#if shown.step === 'failed'}
    <ReadingFailure
      words={t('The corrections did not load')}
      trouble={shown.trouble}
      isOut={list.isOut}
      onretry={() => void list.load()}
    />
  {:else if shown.step === 'shown'}
    {#if shown.value.changes.length === 0}
      <p data-probe="corrections-none">{t('No correction touches a line yet')}</p>
    {:else}
      <ul>
        {#each shown.value.changes as change (change.version)}
          <li data-probe="correction" class="border-t border-(--text-dimmed) py-2">
            {#each changedFacts(change.rows) as fact (fact.factId)}
              <p>
                <a href="/projects/{projectId}/facts/changes/{change.version}">
                  {#if typeof fact.label === 'string'}
                    <span lang={sourceLanguage}>{fact.label}</span>
                  {:else}
                    {voiceText(fact.label.lineKind)}
                  {/if}
                </a>
              </p>
              <p>{t('Changed: {fields}', { fields: fieldsText(fact) })}</p>
            {/each}
            <p>
              <time datetime={new Date(change.at).toISOString()}>{momentText(change.at)}</time>
            </p>
            <p>{touchedText(change.lines, change.rows[0]?.fact)}</p>
            <p>{waitingText(change.waiting)}</p>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>
