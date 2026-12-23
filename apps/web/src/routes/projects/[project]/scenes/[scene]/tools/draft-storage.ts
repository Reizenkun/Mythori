import { z } from 'zod';
import type { KeptDraft } from '../types/drafts.ts';

const keptDraft = z.object({
  lineId: z.string(),
  number: z.number().int().positive(),
  language: z.string(),
  text: z.string(),
  expectedSeq: z.number().int().positive().nullable(),
  sourceRevision: z.number().int().positive(),
}) satisfies z.ZodType<KeptDraft>;

// Each line has an entry of its own, so that a write touches no other text.
function keyOf(sceneId: string, lineId: string): string {
  return `mythori.draft.${sceneId}.${lineId}`;
}

function draftOf(stored: string | null): KeptDraft | null {
  try {
    return keptDraft.safeParse(JSON.parse(stored ?? '')).data ?? null;
  } catch {
    return null;
  }
}

/** The texts of the scene that were typed and not saved, but for those that cannot be read. */
export function storedDrafts(sceneId: string): KeptDraft[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(keyOf(sceneId, '')))
      .map((key) => draftOf(localStorage.getItem(key)))
      .filter((draft) => draft !== null);
  } catch {
    return [];
  }
}

/** Keeps the text for the next start. A storage that refuses leaves it to the window alone. */
export function storeDraft(sceneId: string, draft: KeptDraft): void {
  try {
    localStorage.setItem(keyOf(sceneId, draft.lineId), JSON.stringify(draft));
  } catch {
    // The text stays in its field.
  }
}

export function dropStoredDraft(sceneId: string, lineId: string): void {
  try {
    localStorage.removeItem(keyOf(sceneId, lineId));
  } catch {
    // Such a storage took no text either.
  }
}
