import { z } from 'zod';

/** The longest language tag the program keeps, counted in its canonical form. */
export const LANGUAGE_TAG_MAX_CHARACTERS = 35;

/**
 * A language as a BCP 47 tag, given back in its canonical form, so that one language is stored
 * under one name: `EN-us` becomes `en-US`, and a code that has a newer or a shorter one becomes
 * that one, as `iw` becomes `he` and `jpn` becomes `ja`. It checks the tag's form only, not the
 * registry of languages: a well-formed tag that names no language passes. A tag that is not well
 * formed is refused, one with an underscore or a space among them.
 */
export const languageTag: z.ZodType<string> = z
  .string()
  .transform((tag, ctx) => {
    const canonical = canonicalTag(tag);
    if (canonical === null) {
      ctx.addIssue({ code: 'custom', message: 'A language is a well-formed BCP 47 tag.' });
      return z.NEVER;
    }
    return canonical;
  })
  // After the rewriting, not before it: a canonical form can be longer than the tag it came from.
  .pipe(z.string().max(LANGUAGE_TAG_MAX_CHARACTERS));

/** The canonical form of a tag; null when it is not well formed, which `Intl` tells by a throw. */
function canonicalTag(tag: string): string | null {
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    return canonical ?? null;
  } catch {
    return null;
  }
}
