<script lang="ts">
  import { gender } from '@mythori/shared/schemas/project/facts.ts';
  import { t } from 'yapyak';
  import FormNote from '../../../../../lib/components/form-note.svelte';
  import { genderText } from '../../../../../lib/tools/fact-text/index.ts';
  import type { FactField, FactForm, Facts } from '../types/facts.ts';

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
  // A role has no gender to choose.
  const offered = $derived(
    fields.filter(({ input }) => input !== 'gender' || form.values.isRole !== true),
  );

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
    {#if refused.includes(name)}
      <p role="alert" data-probe="field-refused" data-value={name}>
        {t('This text is too long or holds a character Mythori cannot keep')}
      </p>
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
