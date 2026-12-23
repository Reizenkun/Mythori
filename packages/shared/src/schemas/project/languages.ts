import { z } from 'zod';

/** The longest language tag the program keeps, counted in its canonical form. */
export const LANGUAGE_TAG_MAX_CHARACTERS = 35;

/** The longest text read as a tag: a longer one is refused before `Intl` works on it. */
export const LANGUAGE_TAG_INPUT_MAX_CHARACTERS = 255;

const LANGUAGE_TAG_MESSAGE =
  'A language is a BCP 47 tag such as zh-Hans or pt-BR: the code of a language, then a script, a region and variants if any, and nothing else.';

/**
 * A language as a BCP 47 tag, given back in its canonical form: letter case and codes that were
 * replaced come to one spelling, as `EN-us` becomes `en-US`, `iw` becomes `he` and `jpn` becomes
 * `ja`. Other tags that a person would call the same language stay different: `zh-Hans` is not
 * `zh-CN`. An extension or a private part says how to use a language, not which one it is, so a
 * tag with one is refused. So is a tag `Intl` does not take, a few well-formed ones among them:
 * `i-klingon`, `zh-cmn-Hans`, `x-private`. Only the form is checked, not the registry of
 * languages: a tag that names no language passes.
 */
export const languageTag: z.ZodType<string, string> = z
  .string()
  .max(LANGUAGE_TAG_INPUT_MAX_CHARACTERS)
  .transform((tag, ctx) => {
    const canonical = canonicalTag(tag);
    if (canonical === null || !namesOnlyLanguage(canonical)) {
      ctx.addIssue({ code: 'custom', message: LANGUAGE_TAG_MESSAGE });
      return z.NEVER;
    }
    return canonical;
  })
  // After the rewriting too: a canonical form can be longer than the tag it came from.
  .pipe(z.string().max(LANGUAGE_TAG_MAX_CHARACTERS));

/** The canonical form of a tag; null for one `Intl` does not take, which it tells by a throw. */
function canonicalTag(tag: string): string | null {
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    return canonical ?? null;
  } catch {
    return null;
  }
}

/** Whether a canonical tag holds no extension and no private part: its base name leaves them out. */
function namesOnlyLanguage(canonical: string): boolean {
  return new Intl.Locale(canonical).baseName === canonical;
}
