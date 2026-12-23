import { factsBundle } from '@mythori/shared/contract/facts-bundle.ts';
import { linesBundle } from '@mythori/shared/contract/project-bundle.ts';
import type { FactsBundle } from '@mythori/shared/types/project/facts-bundle.ts';
import type { LinesBundle } from '@mythori/shared/types/project-bundle.ts';
import type { z } from 'zod';
import type { BundleIssue } from '../types/import.ts';

type CheckedBundle =
  | { kind: 'taken'; bundle: LinesBundle }
  | { kind: 'refused'; issues: BundleIssue[] };

type CheckedFacts =
  | { kind: 'taken'; bundle: FactsBundle }
  | { kind: 'refused'; issues: BundleIssue[] };

// zod names an unknown field in its message, and such a name can be a text of the project.
const UNKNOWN_FIELD = 'The form has no such field.';

const REPEATED = 'The key stands in the list a second time.';
const NO_SCENE = 'The bundle has no such scene.';
const NO_PLACE = 'The bundle has no such place.';
const NO_LINE = 'The bundle has no such line.';
const SECOND_ANSWER = 'It is a second answer of a human about the way between the two scenes.';
const NO_HISTORY = 'The line has a translation and no version.';
const OTHER_TEXT = 'The translation is not the text of the last version of the line.';

/** A copy of the bundle, when its form is right and everything it names is in it. */
export function checkedBundle(given: unknown): CheckedBundle {
  const read = linesBundle.safeParse(given);
  if (!read.success) {
    return { kind: 'refused', issues: issuesOfForm(read.error) };
  }
  const bundle = read.data;
  const issues = [...repeatedKeys(bundle), ...unknownNames(bundle), ...wrongHistories(bundle)];
  return issues.length === 0 ? { kind: 'taken', bundle } : { kind: 'refused', issues };
}

/**
 * A copy of the bundle of facts, when its form is right and no key stands in a list twice. The
 * rest is for whoever makes the facts to check: it does so for every one of them.
 */
export function checkedFacts(given: unknown): CheckedFacts {
  const read = factsBundle.safeParse(given);
  if (!read.success) {
    return { kind: 'refused', issues: issuesOfForm(read.error) };
  }
  const bundle = read.data;
  const { characters, terms, addresses } = bundle;
  const issues = [
    ...repeatedIn(keysOf(characters)).map((n) => at(`characters.${n}.key`, REPEATED)),
    ...repeatedIn(keysOf(terms)).map((n) => at(`terms.${n}.key`, REPEATED)),
    ...repeatedIn(keysOf(addresses)).map((n) => at(`addresses.${n}.key`, REPEATED)),
  ];
  return issues.length === 0 ? { kind: 'taken', bundle } : { kind: 'refused', issues };
}

function issuesOfForm({ issues }: z.core.$ZodError): BundleIssue[] {
  return issues.map(({ code, path, message }) => ({
    path: path.join('.'),
    message: code === 'unrecognized_keys' ? UNKNOWN_FIELD : message,
  }));
}

function repeatedKeys({ places, scenes, edges, lines, versions }: LinesBundle): BundleIssue[] {
  const answers = edges.map(({ origin, from, to }) => {
    return origin === 'human' ? JSON.stringify([from, to]) : null;
  });
  return [
    ...repeatedIn(places.map((place) => place.name)).map((n) => at(`places.${n}.name`, REPEATED)),
    ...repeatedIn(keysOf(scenes)).map((n) => at(`scenes.${n}.key`, REPEATED)),
    ...repeatedIn(keysOf(edges)).map((n) => at(`edges.${n}.key`, REPEATED)),
    ...repeatedIn(answers).map((n) => at(`edges.${n}`, SECOND_ANSWER)),
    ...repeatedIn(keysOf(lines)).map((n) => at(`lines.${n}.key`, REPEATED)),
    ...repeatedIn(keysOf(versions)).map((n) => at(`versions.${n}.key`, REPEATED)),
  ];
}

/** The places in the list where a key stands that was in it before; a null is no key. */
function repeatedIn(keys: readonly (string | null)[]): number[] {
  const seen = new Set<string>();
  return keys.flatMap((key, index) => {
    if (key === null) {
      return [];
    }
    const isRepeated = seen.has(key);
    seen.add(key);
    return isRepeated ? [index] : [];
  });
}

function unknownNames(bundle: LinesBundle): BundleIssue[] {
  const { places, scenes, edges, entrySceneKey, lines, versions } = bundle;
  const sceneKeys = new Set(keysOf(scenes));
  const placeNames = new Set(places.map((place) => place.name));
  const lineKeys = new Set(keysOf(lines));
  const isEntryKnown = entrySceneKey === null || sceneKeys.has(entrySceneKey);
  const isViaKnown = (key: string | null) => key === null || lineKeys.has(key);
  return [
    ...(isEntryKnown ? [] : [at('entrySceneKey', NO_SCENE)]),
    ...edges.flatMap(({ from, to, viaLineKey }, n) => [
      ...(sceneKeys.has(from) ? [] : [at(`edges.${n}.from`, NO_SCENE)]),
      ...(sceneKeys.has(to) ? [] : [at(`edges.${n}.to`, NO_SCENE)]),
      ...(isViaKnown(viaLineKey) ? [] : [at(`edges.${n}.viaLineKey`, NO_LINE)]),
    ]),
    ...lines.flatMap(({ sceneKey, place }, n) => [
      ...(sceneKeys.has(sceneKey) ? [] : [at(`lines.${n}.sceneKey`, NO_SCENE)]),
      ...(placeNames.has(place) ? [] : [at(`lines.${n}.place`, NO_PLACE)]),
    ]),
    ...versions.flatMap(({ lineKey }, n) =>
      lineKeys.has(lineKey) ? [] : [at(`versions.${n}.lineKey`, NO_LINE)],
    ),
  ];
}

function wrongHistories({ lines, versions }: LinesBundle): BundleIssue[] {
  // The last one of each line stays in the map.
  const lastTexts = new Map(versions.map(({ lineKey, text }) => [lineKey, text]));
  return lines.flatMap(({ key, translation }, n) => {
    const lastText = lastTexts.get(key);
    if (translation === (lastText ?? null)) {
      return [];
    }
    return [at(`lines.${n}.translation`, lastText === undefined ? NO_HISTORY : OTHER_TEXT)];
  });
}

function keysOf(items: readonly { key: string }[]): string[] {
  return items.map((item) => item.key);
}

function at(path: string, message: string): BundleIssue {
  return { path, message };
}
