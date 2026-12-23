<script lang="ts">
  import type { ProjectSummary } from '@mythori/shared/types/project/projects-api.ts';
  import { t } from 'yapyak';
  import ReadingFailure from '../../../../../lib/components/reading-failure.svelte';
  import { readFacts } from '../../../../../lib/tools/facts/index.ts';
  import { createReading } from '../../../../../lib/tools/reading/index.ts';
  import { answerFieldId, groupKey, languageOf } from '../tools/decision-groups.ts';
  import { questionText } from '../tools/decision-text.ts';
  import type { DecisionGroup, Decisions } from '../types/decisions.ts';
  import DecisionRow from './decision-row.svelte';

  interface Props {
    decisions: Decisions;
    group: DecisionGroup;
    project: ProjectSummary;
  }

  let { decisions, group, project }: Props = $props();

  const uid = $props.id();

  const language = $derived(languageOf(group, project));
  const list = $derived(decisions.lists.get(groupKey(group)));

  // By the id alone: the groups are read again after every answer, and the characters are not. The
  // first answer that needs them asks for them.
  const projectId = $derived(project.id);
  const cast = $derived.by(() => {
    const ofProject = projectId;
    return createReading((signal) => readFacts(ofProject, signal));
  });

  $effect(() => {
    const opened = cast;
    return () => opened.stop();
  });

  function toggle(event: Event & { currentTarget: HTMLDetailsElement }): void {
    if (event.currentTarget.open) {
      decisions.open(group);
    }
  }
</script>

<details
  data-probe="group"
  data-value={group.question}
  data-focus-to="{uid}-head"
  class="border-t border-(--text-dimmed) py-2"
  ontoggle={toggle}
>
  <summary id="{uid}-head">
    <h2 class="inline">{questionText(group.question, language)}</h2>
    <span class="block">{t('Questions: {count}', { count: group.open })}</span>
    <span class="block">{t('Lines they are about: {count}', { count: group.lines })}</span>
  </summary>
  <!-- One region for the group's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status" data-probe="list-status">
    {#if list?.isReading}
      <p>{t('Reading the questions')}</p>
    {/if}
  </div>
  {#if list !== undefined}
    <ul>
      {#each list.rows as row, index (row.id)}
        <DecisionRow
          {decisions}
          {row}
          nextId={list.rows[index + 1]?.id}
          {language}
          {project}
          {cast}
        />
      {/each}
    </ul>
    {#if list.trouble !== null}
      <ReadingFailure
        words={t('The questions did not load')}
        trouble={list.trouble}
        isOut={list.isReading}
        onretry={() => decisions.readAgain(group)}
      />
    {:else if list.rows.length > 0 && list.rows.length < list.total}
      <!-- The button leaves with the last decision: the keyboard goes on from the row above. -->
      <div data-focus-to={answerFieldId(list.rows.at(-1)?.id ?? '')}>
        <p data-probe="list-shown">
          {t('Shown: {shown} of {total}', { shown: list.rows.length, total: list.total })}
        </p>
        <button
          type="button"
          data-probe="show-more"
          aria-disabled={list.isReading ? 'true' : undefined}
          onclick={() => decisions.showMore(group)}
        >
          {t('Show more')}
        </button>
      </div>
    {/if}
  {/if}
</details>
