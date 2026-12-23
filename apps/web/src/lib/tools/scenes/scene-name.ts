import type { SceneHead } from '@mythori/shared/types/project/projects-api.ts';

/** The scene's name: its key when it has no title, or a blank one. */
export function sceneName({ title, key }: Pick<SceneHead, 'title' | 'key'>): string {
  return title === null || title.trim() === '' ? key : title;
}
