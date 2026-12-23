<script lang="ts">
  import { narratorPerson } from '@mythori/shared/schemas/project/facts.ts';
  import type { FactsAnswer, NarratorAnswer } from '@mythori/shared/types/project/facts-api.ts';
  import { untrack } from 'svelte';
  import { t } from 'yapyak';
  import { fieldText, noCharacterText, personText } from '../../tools/fact-text/index.ts';
  import { handOverFocus } from '../../tools/focus/index.ts';
  import { NO_CHARACTER } from '../../tools/narrator/index.ts';
  import type { NarratorChoice } from '../../types/fact-edits.ts';
  import type { Reading } from '../../types/reading.ts';
  import ReadingFailure from '../reading-failure.svelte';

  type Character = NonNullable<NonNullable<NarratorAnswer['narrator']>['character']>;

  interface Props {
    choice: NarratorChoice;
    onchange: (choice: NarratorChoice) => void;
    /** The project's facts, for its characters. Read once a first person is chosen. */
    cast: Reading<FactsAnswer>;
    /** Who says «I» now: he can be chosen before the characters are read. */
    teller?: Character | null;
    /** The id of the first field. */
    id: string;
    /** The id of the element that names the scene. */
    subjectid: string;
    isSaving: boolean;
  }

  let { choice, onchange, cast, teller = null, id, subjectid, isSaving }: Props = $props();

  const uid = $props.id();

  const isFirst = $derived(choice.person === 'first');
  const shown = $derived(cast.state);
  const characters = $derived.by(() => {
    const read: readonly Character[] = shown.step === 'shown' ? shown.value.characters : [];
    const isRead = read.some((character) => character.id === teller?.id);
    return teller === null || isRead ? read : [teller, ...read];
  });
  const sourceLanguage = $derived(
    shown.step === 'shown' ? shown.value.project.sourceLanguage : undefined,
  );

  // A good reading takes "Try again" off the page.
  handOverFocus(() => void cast.state);

  $effect(() => {
    if (isFirst && shown.step === 'loading') {
      untrack(() => void cast.load());
    }
  });

  function choosePerson(given: string): void {
    onchange({ ...choice, person: narratorPerson.safeParse(given).data ?? '' });
  }
</script>

<div data-focus-to="{uid}-teller">
  <label class="block" for={id}>
    <span id="{uid}-person-label">{fieldText('person')}</span>
    <select
      {id}
      name="person"
      aria-labelledby="{subjectid} {uid}-person-label"
      value={choice.person}
      disabled={isSaving}
      onchange={(event) => choosePerson(event.currentTarget.value)}
    >
      <option value="">{t('Not said')}</option>
      {#each narratorPerson.options as option (option)}
        <option value={option}>{personText(option)}</option>
      {/each}
    </select>
  </label>
  {#if isFirst}
    <label class="block" for="{uid}-teller">
      <span id="{uid}-teller-label">{fieldText('characterId')}</span>
      <select
        id="{uid}-teller"
        name="characterId"
        aria-labelledby="{subjectid} {uid}-teller-label"
        value={choice.teller}
        disabled={isSaving}
        onchange={(event) => onchange({ ...choice, teller: event.currentTarget.value })}
      >
        <option value="">{t('Choose a character')}</option>
        <option value={NO_CHARACTER}>{noCharacterText()}</option>
        {#each characters as character (character.id)}
          <option value={character.id} lang={sourceLanguage}>{character.sourceName}</option>
        {/each}
      </select>
    </label>
  {/if}
  <!-- There before its words: a screen reader tells what changes inside a region. -->
  <div role="status" data-probe="cast-status">
    {#if isFirst && cast.isOut}
      <p>{t('Reading the characters')}</p>
    {/if}
  </div>
  {#if isFirst && shown.step === 'failed'}
    <ReadingFailure
      words={t('The characters did not load')}
      trouble={shown.trouble}
      isOut={cast.isOut}
      onretry={() => void cast.load()}
    />
  {/if}
</div>
