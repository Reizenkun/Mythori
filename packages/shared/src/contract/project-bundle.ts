import { z } from 'zod';
import { languageTag } from '../schemas/project/languages.ts';
import { adapterManifest, barrier, lineKind, sceneEdge } from '../schemas/project/normalized.ts';
import {
  changedBy,
  edgeOrigin,
  keyText,
  placeOrigin,
  projectKind,
  storableText,
} from '../schemas/project/projects.ts';

// What the machine module's reader of an earlier project hands to the data module's writer. The
// writer takes nothing on trust, so every object is strict: a field under a wrong name is refused,
// or it would be dropped and the project would lack it without a word.

/** The version of the bundle's form. */
export const LINES_BUNDLE_FORMAT = 1;

export const BUNDLE_PLACES_LIMIT = 1000;
export const BUNDLE_SCENES_LIMIT = 50_000;
export const BUNDLE_EDGES_LIMIT = 200_000;
export const BUNDLE_LINES_LIMIT = 200_000;
export const BUNDLE_VERSIONS_LIMIT = 1_000_000;
export const BUNDLE_LINE_TOKENS_LIMIT = 1000;
export const BUNDLE_TEXT_MAX_CHARACTERS = 100_000;

const textOrEmpty = storableText.max(BUNDLE_TEXT_MAX_CHARACTERS);

/** Not empty: where a text may be missing, null says so, and an empty one would say it again. */
const text = textOrEmpty.min(1);

/** A moment, in ms since 1970. */
const moment = z.number().int().nonnegative();

const project = z.strictObject({
  name: text.refine((name) => name.trim() !== '', { error: 'The name of a project is not blank.' }),
  kind: projectKind,
  sourceLanguage: languageTag,
  targetLanguage: languageTag,
  notesLanguage: languageTag,
  createdAt: moment,
});

const adapterWindow = adapterManifest.shape.windows.valueType;
const adapterFont = adapterWindow.shape.font.unwrap().unwrap();

/**
 * The window an adapter describes, as the adapter wrote it: what it left out stays left out, and
 * whoever reads the window fills it in by the adapter's own form. That form drops a field it does
 * not know and takes any text, so both are closed here.
 */
const placeWindow = z
  .strictObject({
    ...withoutDefaults(adapterWindow.shape),
    kinds: adapterWindow.shape.kinds.max(lineKind.options.length),
    font: z.strictObject(withoutDefaults(adapterFont.shape)).nullable().optional(),
  })
  .refine((window) => textsIn(window).every((found) => textOrEmpty.safeParse(found).success), {
    error: `A text of a window holds no null character and no lone half of a surrogate pair, and at most ${BUNDLE_TEXT_MAX_CHARACTERS} characters.`,
  });

const place = z.strictObject({
  name: keyText,
  origin: placeOrigin,
  /** Null for a place no window describes. */
  window: placeWindow.nullable(),
});

const scene = z.strictObject({
  key: keyText,
  file: text.nullable(),
  /** The scene's own name, from the game. */
  title: text.nullable(),
  /** The name it was given in the project. */
  givenTitle: text.nullable(),
});

const edge = z.strictObject({
  /** The keys of the two scenes. */
  from: keyText,
  to: keyText,
  kind: sceneEdge.shape.kind,
  confidence: sceneEdge.shape.confidence,
  viaLineKey: keyText.nullable(),
  condition: text.nullable(),
  origin: edgeOrigin,
  isConfirmed: z.boolean(),
});

const line = z.strictObject({
  key: keyText,
  sceneKey: keyText,
  file: text.nullable(),
  locator: text,
  kind: lineKind,
  /** The name of the place that shows it. */
  place: keyText,
  /** The speaker as the files name him; null for a line nobody speaks. */
  speaker: keyText.nullable(),
  /** The name shown to the player when it differs. */
  speakerDisplay: text.nullable(),
  source: text,
  tokens: z.array(text).max(BUNDLE_LINE_TOKENS_LIMIT),
  voice: text.nullable(),
  label: text.nullable(),
  /** Empty for a line with no command before it. */
  commandSignature: textOrEmpty,
  canJoinNext: z.boolean(),
  barrierAfter: barrier.nullable(),
  canBlank: z.boolean(),
  maxBytes: z.number().int().positive().nullable(),
  /** Why the line is closed for translation; null for a line that is translated. */
  notTranslatedReason: text.nullable(),
  /** The translation the line has now; null for none. */
  translation: text.nullable(),
});

const version = z.strictObject({
  key: keyText,
  lineKey: keyText,
  /** Null for a translation that was cleared. */
  text: text.nullable(),
  changedBy,
  modelId: text.nullable(),
  reason: text.nullable(),
  /** Whether it was made from the original the line has now; null when that is not known. */
  isByCurrentOriginal: z.boolean().nullable(),
  createdAt: moment,
});

/**
 * A project's lines with the history of their translation. It checks the form of each part alone:
 * whether a key names something in the bundle is the writer's to check.
 */
export const linesBundle = z.strictObject({
  format: z.literal(LINES_BUNDLE_FORMAT),
  /** What names the project where it came from: a second bundle with it is the same project. */
  mark: keyText,
  project,
  places: z.array(place).max(BUNDLE_PLACES_LIMIT),
  /** In the order they are read. */
  scenes: z.array(scene).max(BUNDLE_SCENES_LIMIT),
  edges: z.array(edge).max(BUNDLE_EDGES_LIMIT),
  entrySceneKey: keyText.nullable(),
  /** In order inside each scene. */
  lines: z.array(line).max(BUNDLE_LINES_LIMIT),
  /** In the order they were made: two may share one moment. */
  versions: z.array(version).max(BUNDLE_VERSIONS_LIMIT),
});

type WithoutDefaults<Shape extends z.ZodRawShape> = {
  [Name in keyof Shape]: Shape[Name] extends z.ZodDefault<infer Inner>
    ? z.ZodOptional<Inner>
    : Shape[Name];
};

/** The same fields, but one the form would fill in when it is left out may just be left out. */
function withoutDefaults<Shape extends z.ZodRawShape>(shape: Shape): WithoutDefaults<Shape> {
  const fields = Object.entries(shape).map(([name, field]) => {
    const isFilledIn = field instanceof z.ZodDefault;
    return [name, isFilledIn ? z.optional(field.unwrap()) : field];
  });
  return Object.fromEntries(fields);
}

/** Every text inside a value, at any depth. */
function textsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  return Object.values(value).flatMap(textsIn);
}
