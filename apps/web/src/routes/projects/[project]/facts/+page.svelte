<script lang="ts">
  import { PROJECT_NOT_FOUND } from '@mythori/shared/contract/projects-api.ts';
  import type { AddressView } from '@mythori/shared/types/project/facts-api.ts';
  import { untrack } from 'svelte';
  import { t } from 'yapyak';
  import PageLinks from '../../../../lib/components/page-links.svelte';
  import ReadingFailure from '../../../../lib/components/reading-failure.svelte';
  import { handOverFocus, PAGE_HEAD } from '../../../../lib/tools/focus/index.ts';
  import type { PageProps } from './$types';
  import AddressRow from './components/address-row.svelte';
  import CharacterRow from './components/character-row.svelte';
  import Corrections from './components/corrections.svelte';
  import TermRow from './components/term-row.svelte';
  import { createFacts } from './tools/facts.svelte.ts';
  import { windowFactsDoors } from './tools/facts-doors.ts';

  let { data }: PageProps = $props();

  // One project's page can turn into another's without leaving the window: each project has a
  // state of its own.
  const facts = $derived(createFacts(windowFactsDoors(data.projectId)));
  const shown = $derived(facts.state);
  const isShown = $derived(shown.step === 'shown');
  const isUnknown = $derived(
    shown.step === 'failed' &&
      shown.trouble.status === 'refused' &&
      shown.trouble.refusal.code === PROJECT_NOT_FOUND,
  );
  const translatedNames = $derived(
    new Map(
      shown.step === 'shown' ? shown.answer.characters.map(({ id, name }) => [id, name]) : [],
    ),
  );

  // A good reading takes "Try again" off the page, and a value that became the human's its button.
  // "Edit" gives its place to the form, and takes it back.
  handOverFocus(() => {
    void facts.state;
    void facts.openId;
  });

  $effect(() => {
    const opened = facts;
    untrack(() => void opened.load());
    return () => opened.stop();
  });

  // A link can lead to one fact, and the facts come after the page: the window found no row there.
  $effect(() => {
    if (isShown) {
      document.getElementById(location.hash.slice(1))?.scrollIntoView();
    }
  });

  function speakerNameOf({ voice }: AddressView): string | null {
    return 'lineKind' in voice ? null : (translatedNames.get(voice.speakerId) ?? null);
  }
</script>

<svelte:head><title>{t('Facts in Mythori')}</title></svelte:head>

<main data-focus-to={PAGE_HEAD}>
  <PageLinks current="projects" />
  <p><a href="/projects/{data.projectId}">{t('Back to the project')}</a></p>
  <h1 id={PAGE_HEAD} tabindex="-1">{t('Facts')}</h1>
  <!-- One region for the page's whole life: a screen reader tells what changes inside it, not a
    region that comes with its words. -->
  <div role="status" data-probe="facts-status">
    {#if facts.isReading && shown.step !== 'shown'}
      <p>{t('Reading the facts')}</p>
    {/if}
  </div>
  {#if shown.step === 'failed'}
    <ReadingFailure
      words={isUnknown ? t('This project is not in the database') : t('The facts did not load')}
      trouble={isUnknown ? null : shown.trouble}
      isOut={facts.isReading}
      onretry={() => void facts.load()}
    />
  {:else if shown.step === 'shown'}
    {@const { project, language, characters, terms, addresses } = shown.answer}
    {@const { sourceLanguage } = project}
    <p data-probe="project-name">{project.name}</p>
    {#if shown.stale !== null}
      <ReadingFailure
        words={t('What is shown may be out of date')}
        trouble={shown.stale}
        isOut={facts.isReading}
        onretry={() => void facts.load()}
      />
    {/if}
    {#if characters.length + terms.length + addresses.length === 0}
      <p data-probe="facts-none">{t('This project has no facts yet')}</p>
    {:else}
      {@const charactersHead = t('Characters: {count}', { count: characters.length })}
      {@const termsHead = t('Terms: {count}', { count: terms.length })}
      {@const addressesHead = t('Forms of address: {count}', { count: addresses.length })}
      <!-- A game has hundreds of characters, and the terms stand after them all. -->
      <ul data-probe="facts-contents">
        <li><a href="#characters">{charactersHead}</a></li>
        <li><a href="#terms">{termsHead}</a></li>
        <li><a href="#addresses">{addressesHead}</a></li>
        <li><a href="#corrections">{t('Corrections')}</a></li>
      </ul>
      <h2 id="characters" tabindex="-1">{charactersHead}</h2>
      <ul>
        {#each characters as character (character.id)}
          <CharacterRow {facts} {character} {sourceLanguage} {language} />
        {/each}
      </ul>
      <h2 id="terms" tabindex="-1">{termsHead}</h2>
      <ul>
        {#each terms as term (term.id)}
          <TermRow {facts} {term} projectId={data.projectId} {sourceLanguage} {language} />
        {/each}
      </ul>
      <h2 id="addresses" tabindex="-1">{addressesHead}</h2>
      <ul>
        {#each addresses as address (address.id)}
          <AddressRow
            {facts}
            {address}
            speakerName={speakerNameOf(address)}
            {sourceLanguage}
            {language}
          />
        {/each}
      </ul>
      <Corrections projectId={data.projectId} version={shown.answer.version} {sourceLanguage} />
    {/if}
  {/if}
</main>
