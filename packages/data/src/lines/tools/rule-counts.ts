import {
  checkedCodes,
  glyphLimit,
  placeRuleIssues,
  uncheckedRules,
} from '@mythori/shared/place-rules/check.ts';
import { withPlaceReplacements } from '@mythori/shared/place-rules/replace.ts';
import type { PlacedTranslation, PlaceOfProject, PlaceRuleCounts } from '../types/lines.ts';

type RuledPlace = Pick<PlaceOfProject, 'name' | 'rules'>;

/**
 * Counts the translations of a project by the rules of its places: for each language that has one,
 * every place in the order given, one with no translation too, and then the lines without a place
 * when there are any.
 */
export function countPlaceRules(
  places: readonly PlaceOfProject[],
  texts: readonly PlacedTranslation[],
): PlaceRuleCounts[] {
  const byLanguage = Map.groupBy(texts, (text) => text.language);
  return [...byLanguage.keys()].sort().flatMap((language) => {
    const byPlace = Map.groupBy(byLanguage.get(language) ?? [], (text) => text.placeId);
    const counts = places.map((place) => countsOf(place, language, byPlace.get(place.id) ?? []));
    const withoutPlace = byPlace.get(null);
    return withoutPlace === undefined
      ? counts
      : [...counts, countsOf(null, language, withoutPlace)];
  });
}

/** Lines without a place have no rules: nothing is known of what shows them. */
function countsOf(
  place: RuledPlace | null,
  language: string,
  texts: readonly PlacedTranslation[],
): PlaceRuleCounts {
  const rules = place?.rules ?? {};
  const byCode: PlaceRuleCounts['byCode'] = {};
  for (const code of checkedCodes(rules)) {
    byCode[code] = 0;
  }
  let replaced = 0;
  let left = 0;
  for (const { placed } of texts) {
    const codes = new Set(placeRuleIssues(placed, rules).map((issue) => issue.code));
    for (const code of codes) {
      byCode[code] = (byCode[code] ?? 0) + 1;
    }
    const { text, changes } = withPlaceReplacements(placed, rules);
    replaced += changes.length > 0 ? 1 : 0;
    left += placeRuleIssues({ ...placed, text }, rules).length > 0 ? 1 : 0;
  }
  return {
    place: place?.name ?? null,
    language,
    lines: texts.length,
    byCode,
    replaced,
    left,
    glyphLimit: glyphLimit(rules),
    unchecked: uncheckedRules(rules),
  };
}
