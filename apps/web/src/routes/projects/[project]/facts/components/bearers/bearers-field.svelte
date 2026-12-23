<script lang="ts">
  import type { Bearer } from '@mythori/shared/types/project/facts.ts';
  import type { CharacterView } from '@mythori/shared/types/project/facts-api.ts';
  import { t } from 'yapyak';
  import { handOverFocus } from '../../../../../../lib/tools/focus/index.ts';
  import { bearerKey } from '../../tools/form-values.ts';
  import BearerName from './bearer-name.svelte';

  interface Props {
    /** The id of the field that takes a character. */
    id: string;
    label: string;
    held: readonly Bearer[];
    characters: readonly CharacterView[];
    projectId: string;
    sourceLanguage: string;
    isSaving: boolean;
    onchange: (held: readonly Bearer[]) => void;
  }

  let { id, label, held, characters, projectId, sourceLanguage, isSaving, onchange }: Props =
    $props();

  const uid = $props.id();

  // Whom the field below names now. A choice counts at once: one that waited for a press of its own
  // would be lost by "Save".
  let chosenId = $state('');

  const cards = $derived(new Map(characters.map((character) => [character.id, character])));
  const listed = $derived(held.filter(({ characterId }) => characterId !== chosenId));
  const offered = $derived.by(() => {
    const taken = new Set(listed.map(({ characterId }) => characterId));
    return characters.filter((character) => !taken.has(character.id));
  });

  // "Remove" and "Add another" leave the page once they are pressed.
  handOverFocus(() => {
    void held;
    void chosenId;
  });

  function choose(characterId: string): void {
    // Read before the choice is changed: whom the field named until now is left out of it.
    const others = listed;
    chosenId = characterId;
    onchange(characterId === '' ? others : [...others, { characterId }]);
  }

  function remove(bearer: Bearer): void {
    if (!isSaving) {
      onchange(held.filter((other) => other !== bearer));
    }
  }

  function addAnother(): void {
    if (!isSaving) {
      chosenId = '';
    }
  }

  function optionText({ sourceName, name }: CharacterView): string {
    return name === null ? sourceName : `${sourceName} (${name})`;
  }
</script>

<fieldset data-probe="bearers-field" data-focus-to={id}>
  <legend>{label}</legend>
  {#if listed.length > 0}
    <ul>
      {#each listed as bearer, index (bearerKey(bearer))}
        <li data-probe="bearer">
          <span id="{uid}-name-{index}">
            <BearerName
              name={cards.get(bearer.characterId)?.sourceName ?? bearer.characterId}
              {bearer}
              {projectId}
              {sourceLanguage}
            />
          </span>
          <!-- Not disabled while the edit is saved: a disabled button loses the keyboard's focus. -->
          <button
            type="button"
            id="{uid}-remove-{index}"
            aria-labelledby="{uid}-name-{index} {uid}-remove-{index}"
            aria-disabled={isSaving ? 'true' : undefined}
            onclick={() => remove(bearer)}
          >
            {t('Remove')}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <label for={id}>{t('Character')}</label>
  <select
    {id}
    name="bearers"
    value={chosenId}
    disabled={isSaving}
    onchange={(event) => choose(event.currentTarget.value)}
  >
    <option value="">{t('Choose a character')}</option>
    {#each offered as character (character.id)}
      <option value={character.id} lang={sourceLanguage}>{optionText(character)}</option>
    {/each}
  </select>
  {#if chosenId !== ''}
    <button type="button" aria-disabled={isSaving ? 'true' : undefined} onclick={addAnother}>
      {t('Add another')}
    </button>
  {/if}
</fieldset>
