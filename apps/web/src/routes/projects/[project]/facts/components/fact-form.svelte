<script lang="ts">
  import { gender, termKind } from '@mythori/shared/schemas/project/facts.ts';
  import { t } from 'yapyak';
  import FieldRefused from '../../../../../lib/components/facts/field-refused.svelte';
  import FormNote from '../../../../../lib/components/form-note.svelte';
  import { genderText, termKindText } from '../../../../../lib/tools/fact-text/index.ts';
  import { isOffered } from '../tools/form-values.ts';
  import type { FactField, FactForm, Facts } from '../types/facts.ts';
  import BearersField from './bearers/bearers-field.svelte';

  interface Props {
    facts: Facts;
    form: FactForm;
    fields: FactField[];
    /** The id of the element that names the fact. */
    sourceid: string;
    /** The id of the first field: it takes the focus when the form opens. */
    startid: string;
  }

  let { facts, form, fields, sourceid, startid }: Props = $props();

  const note = $derived(form.note);
  const refused = $derived(note?.kind === 'refused' ? note.fields : []);
  const offered = $derived(fields.filter(({ name }) => isOffered(name, form.values)));
  // A term's bearers are chosen among the characters on the page.
  const answer = $derived(facts.state.step === 'shown' ? facts.state.answer : null);

  function save(event: SubmitEvent): void {
    event.preventDefault();
    void facts.save();
  }
</script>

<form data-probe="fact-form" aria-labelledby={sourceid} onsubmit={save}>
  {#each offered as { name, label, input, language }, index (name)}
    {@const id = index === 0 ? startid : `${startid}-${name}`}
    {@const held = form.values[name] ?? ''}
    {@const text = typeof held === 'string' ? held : ''}
    {#if typeof held === 'object'}
      {#if answer !== null}
        <BearersField
          {id}
          {label}
          {held}
          characters={answer.characters}
          projectId={answer.project.id}
          sourceLanguage={answer.project.sourceLanguage}
          isSaving={form.isSaving}
          onchange={(bearers) => facts.type(name, bearers)}
        />
      {/if}
    {:else}
      <label class="block" for={id}>
        {label}
        {#if input === 'gender'}
          <select
            {id}
            {name}
            value={text}
            disabled={form.isSaving}
            onchange={(event) => facts.type(name, event.currentTarget.value)}
          >
            <option value="">{t('Not known')}</option>
            {#each gender.options as option (option)}
              <option value={option}>{genderText(option)}</option>
            {/each}
          </select>
        {:else if input === 'kind'}
          <select
            {id}
            {name}
            value={text}
            disabled={form.isSaving}
            onchange={(event) => facts.type(name, event.currentTarget.value)}
          >
            <option value="">{t('Not said')}</option>
            {#each termKind.options as option (option)}
              <option value={option}>{termKindText(option)}</option>
            {/each}
          </select>
        {:else if input === 'role'}
          <input
            type="checkbox"
            {id}
            {name}
            checked={held === true}
            disabled={form.isSaving}
            onchange={(event) => facts.type(name, event.currentTarget.checked)}
          >
        {:else if input === 'line'}
          <input
            type="text"
            {id}
            {name}
            class="block w-full"
            lang={language}
            value={text}
            readonly={form.isSaving}
            oninput={(event) => facts.type(name, event.currentTarget.value)}
          >
        {:else}
          <textarea
            {id}
            {name}
            class="block w-full field-sizing-content"
            rows="2"
            lang={language}
            value={text}
            readonly={form.isSaving}
            oninput={(event) => facts.type(name, event.currentTarget.value)}
          ></textarea>
        {/if}
      </label>
    {/if}
    {#if refused.includes(name)}
      <FieldRefused field={name} />
    {/if}
  {/each}
  {#if note !== null && note.kind !== 'unchanged' && note.kind !== 'refused'}
    <FormNote {note} />
  {/if}
  <!-- Not disabled while the edit is saved: a disabled button loses the keyboard's focus. -->
  <button type="submit" aria-disabled={form.isSaving ? 'true' : undefined}>{t('Save')}</button>
  <button
    type="button"
    aria-disabled={form.isSaving ? 'true' : undefined}
    onclick={() => facts.cancel()}
  >
    {t('Cancel')}
  </button>
</form>
