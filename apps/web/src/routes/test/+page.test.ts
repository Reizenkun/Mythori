import { isRedirect } from '@sveltejs/kit';
import { expect, test } from 'vitest';
import { load } from '../+page.ts';

function thrownBy(act: () => void): unknown {
  try {
    act();
  } catch (error) {
    return error;
  }
  throw new Error('Nothing was thrown.');
}

test('the root sends on to the work screen', () => {
  const thrown = thrownBy(load);

  expect(isRedirect(thrown)).toBe(true);
  expect(thrown).toMatchObject({ status: 307, location: '/work' });
});
