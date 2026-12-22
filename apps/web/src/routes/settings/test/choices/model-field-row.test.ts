// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { setLocale } from 'yapyak';
import ModelFieldRow from '../../components/model-field-row.svelte';
import { createChoices } from '../../tools/choices.svelte.ts';
import type { FieldChoice } from '../../types/choices.ts';
import { ok } from '../fakes/api-answers.ts';
import { button, pick, picked, press } from '../fakes/controls.ts';
import { fiveChoices, heldChoiceDoors } from '../fakes/model-choices.ts';
import { card, FIRST_ID } from '../fakes/service-cards.ts';

const LARGE = { id: 'vendor/large', name: null };
const SMALL = { id: 'vendor/small', name: null };
const STRONG: FieldChoice = {
  field: 'strong',
  serviceId: FIRST_ID,
  modelId: LARGE.id,
  params: {},
};

let mounted: Record<string, unknown> | null = null;

// The strong model's row with its change open, by a press of its button, and another model than the
// stored one picked.
async function showChanged() {
  const held = heldChoiceDoors();
  const choices = createChoices(held.doors);
  choices.load();
  await held.lists.give(0, ok(fiveChoices(STRONG)));
  const props = { choices, services: [card()], choice: STRONG };
  mounted = mount(ModelFieldRow, { target: document.body, props });
  flushSync();
  button('Change')?.focus();
  press('Change');
  await held.models.give(0, ok([LARGE, SMALL]));
  pick('Model', 'vendor/small');
  return held;
}

function selects(): number {
  return document.querySelectorAll('select').length;
}

beforeEach(() => {
  setLocale('en');
});

afterEach(async () => {
  if (mounted !== null) {
    await unmount(mounted);
    mounted = null;
  }
  document.body.replaceChildren();
});

describe('the button of an open change', () => {
  test('closes it without a request, and opens it anew at the stored choice', async () => {
    const { models, sets } = await showChanged();
    expect(button('Change')?.getAttribute('aria-expanded')).toBe('true');

    press('Change');
    expect(selects()).toBe(0);
    expect(button('Change')?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button('Change'));
    expect(sets.asked).toEqual([]);
    press('Change');
    await models.give(1, ok([LARGE, SMALL]));

    expect(button('Change')?.getAttribute('aria-expanded')).toBe('true');
    expect(picked('Model')).toBe('vendor/large');
  });

  test('does nothing while the choice is being saved', async () => {
    const { sets } = await showChanged();
    press('Save');

    press('Change');

    expect(selects()).toBe(2);
    expect(picked('Model')).toBe('vendor/small');
    expect(sets.asked).toHaveLength(1);
  });
});
