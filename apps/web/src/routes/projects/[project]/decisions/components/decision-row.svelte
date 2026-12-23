<script lang="ts">
  import type { DecisionRow } from '@mythori/shared/types/project/decisions-api.ts';
  import type { FactsAnswer } from '@mythori/shared/types/project/facts-api.ts';
  import type { ProjectSummary } from '@mythori/shared/types/project/projects-api.ts';
  import { t } from 'yapyak';
  import { touchedText } from '../../../../../lib/tools/fact-text/index.ts';
  import { languageName } from '../../../../../lib/tools/languages/index.ts';
  import { sceneName } from '../../../../../lib/tools/scenes/index.ts';
  import type { Reading } from '../../../../../lib/types/reading.ts';
  import { answerFieldId } from '../tools/decision-groups.ts';
  import type { Decisions } from '../types/decisions.ts';
  import GenderAnswer from './gender-answer.svelte';
  import NameAnswer from './name-answer.svelte';
  import NarratorAnswer from './narrator-answer.svelte';
  import BearerAnswer from './titles/bearer-answer.svelte';
  import FormAnswer from './titles/form-answer.svelte';

  interface Props {
    decisions: Decisions;
    row: DecisionRow;
    /** The decision after this one: an answered row gives the keyboard's focus to it. */
    nextId: string | undefined;
    /** The language the character is named in, and the title translated into. */
    language: string;
    project: ProjectSummary;
    /** The project's facts, for the characters an answer chooses among. */
    cast: Reading<FactsAnswer>;
  }

  let { decisions, row, nextId, language, project, cast }: Props = $props();

  const uid = $props.id();

  const { sourceLanguage } = $derived(project);
  const subject = $derived(
    row.character?.sourceName ?? row.speaker?.designation ?? row.term?.source,
  );
  const name = $derived(row.character?.name ?? row.term?.target ?? null);
</script>

<li
  data-probe="decision"
  data-focus-to={nextId === undefined ? undefined : answerFieldId(nextId)}
  class="border-t border-(--text-dimmed) py-2"
>
  {#if subject !== undefined}
    <p id="{uid}-subject" lang={sourceLanguage} data-probe="subject">{subject}</p>
  {:else if row.scene !== undefined}
    <p id="{uid}-subject" lang={sourceLanguage} data-probe="subject">
      <a href="/projects/{project.id}/scenes/{row.scene.id}">{sceneName(row.scene)}</a>
    </p>
  {/if}
  {#if name !== null}
    <p lang={language} data-probe="translated-name">{name}</p>
  {/if}
  <p>{touchedText(row.lines, row.scene === undefined ? undefined : 'narrator')}</p>
  {#each row.languages as lines (lines.language)}
    <p>
      {t('{language}: {translated} translated, {byHuman} changed by a human or on his word', {
        language: languageName(lines.language),
        translated: lines.translated,
        byHuman: lines.byHuman,
      })}
    </p>
  {/each}
  {#if row.question === 'character_gender'}
    <GenderAnswer {decisions} {row} subjectid="{uid}-subject" />
  {:else if row.question === 'character_name'}
    <NameAnswer {decisions} {row} subjectid="{uid}-subject" {language} />
  {:else if row.question === 'term_form' && row.term !== undefined}
    <FormAnswer
      {decisions}
      {row}
      term={row.term}
      subjectid="{uid}-subject"
      {language}
      {sourceLanguage}
    />
  {:else if row.question === 'term_bearer' && row.term !== undefined}
    <BearerAnswer
      {decisions}
      {row}
      term={row.term}
      subjectid="{uid}-subject"
      projectId={project.id}
    />
  {:else if row.question === 'scene_narrator'}
    <NarratorAnswer {decisions} {row} subjectid="{uid}-subject" {cast} {sourceLanguage} />
  {:else if row.question === 'speaker_card'}
    <p data-probe="no-answer">
      {t('Mythori cannot add a character yet, so this question has no answer here.')}
    </p>
  {/if}
</li>
