import { redirect } from '@sveltejs/kit';

/** The program opens at the root: the work screen is its first page. */
export function load(): never {
  redirect(307, '/work');
}
