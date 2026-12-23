<script lang="ts">
  import { gender } from '@mythori/shared/schemas/project/facts.ts';
  import { t } from 'yapyak';
  import TechnicalDetails from '../../../../../lib/components/technical-details.svelte';
  import { genderText } from '../../../../../lib/tools/fact-text/index.ts';
  import { troubleDetail, troubleText } from '../../../../../lib/tools/failure-text/index.ts';
  import { formNoteText } from '../tools/fact-text.ts';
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

  function save(event: SubmitEvent): void {
    event.preventDefault();
    void facts.save();
  }
</script>

<form data-probe="fact-form" aria-labelledby={sourceid} onsubmit={save}>
  {#each fields as { name, label, input, language }, index (name)}
    {@const id = index === 0 ? startid : `${startid}-${name}`}
    {@const text = form.texts[name] ?? ''}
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
    <div role="alert" data-probe="form-note" data-value={note.kind}>
      <p>{formNoteText(note)}</p>
      {#if note.kind === 'trouble'}
        <p>{troubleText(note.trouble)}</p>
        <TechnicalDetails detail={troubleDetail(note.trouble)} isEnglish={true} />
      {/if}
    </div>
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
