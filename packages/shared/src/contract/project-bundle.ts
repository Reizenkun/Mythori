import { z } from 'zod';
import { languageTag } from '../schemas/project/languages.ts';
import { adapterManifest, barrier, lineKind, sceneEdge } from '../schemas/project/normalized.ts';
import {
  changedBy,
  edgeAnswer,
  edgeOrigin,
  keyText,
  placeOrigin,
  projectKind,
  storableText,
} from '../schemas/project/projects.ts';

// What the machine module's reader of an earlier project hands to the data module's writer. The
// writer takes nothing on trust, so every object is strict: a field under a wrong name is refused,
// or it would be dropped and the project would lack it without a word.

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

// The last moment a Date can hold: the writer turns each moment into one.
const LAST_MOMENT_MS = 8_640_000_000_000_000;

/** A moment, in ms since 1970. */
const moment = z.number().int().nonnegative().max(LAST_MOMENT_MS);

// The largest number an integer column of PostgreSQL holds.
const COLUMN_INTEGER_MAX = 2_147_483_647;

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
const placeWindow = z.strictObject({
  ...asWritten(adapterWindow.shape),
  kinds: adapterWindow.shape.kinds.max(lineKind.options.length),
  font: z.strictObject(asWritten(adapterFont.shape)).nullable().optional(),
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

/**
 * What is said of the step from one scene to another, and by whom. An adapter's row is its finding,
 * and no answer ever changes it. A human's row is his answer about the way from the one scene to
 * the other, at most one for each direction, whether the adapter has a row for it or not. The step
 * holds when the adapter is certain of it or a human confirmed it, unless a human rejected it;
 * `not_known` changes nothing, and only says that he was asked.
 */
const edge = z
  .strictObject({
    /** The key it had where it came from: two edges can be equal in every other field. */
    key: keyText,
    /** The keys of the two scenes. */
    from: keyText,
    to: keyText,
    /** How the game takes the step. A human's row has one too, and it is no part of his answer. */
    kind: sceneEdge.shape.kind,
    /** How sure the adapter is; null in a human's row. */
    confidence: sceneEdge.shape.confidence.nullable(),
    viaLineKey: keyText.nullable(),
    condition: text.nullable(),
    origin: edgeOrigin,
    /** Null in an adapter's row. */
    answer: edgeAnswer.nullable(),
  })
  .refine(
    ({ origin, confidence, answer }) => {
      const isAdapters = origin === 'adapter';
      return (confidence !== null) === isAdapters && (answer === null) === isAdapters;
    },
    {
      error:
        "An adapter's step has a confidence and no answer, and a human's an answer and no confidence.",
    },
  );

const line = z.strictObject({
  key: keyText,
  sceneKey: keyText,
  file: text.nullable(),
  locator: text,
  kind: lineKind,
  /** The name of the place that shows it. */
  place: keyText,
  /**
   * The speaker as the files name him. Null when they name none for the line: whether nobody
   * speaks it or the files do not say who does is not known from it.
   */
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
  maxBytes: z.number().int().positive().max(COLUMN_INTEGER_MAX).nullable(),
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
 * A project's lines with the history of their translation. It checks the form of each part alone,
 * and leaves four things to the writer. Every scene, place and line that is named is in the
 * bundle: whoever makes it leaves out an edge of a scene that is gone, and counts it. No key stands
 * twice in one list. The way from one scene to another has one human's answer at most, and the way
 * back may have its own. The translation of a line is the text of its last version; a line with no
 * version has none.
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

type AsWritten<Shape extends z.ZodRawShape> = {
  [Name in keyof Shape]: Shape[Name] extends z.ZodDefault<infer Inner>
    ? z.ZodOptional<Inner>
    : Shape[Name];
};

/**
 * The adapter's fields with two changes. One the form would fill in when it is left out may just be
 * left out. Every text in a field is one the bundle takes.
 */
function asWritten<Shape extends Record<string, z.ZodType>>(shape: Shape): AsWritten<Shape> {
  const fields = Object.entries(shape).map(([name, field]) => {
    const unfilled = field instanceof z.ZodDefault ? z.optional(field.unwrap()) : field;
    const checked = unfilled.refine(
      (value) => textsIn(value).every((found) => textOrEmpty.safeParse(found).success),
      {
        error: `A text of a window holds no null character and no lone half of a surrogate pair, and at most ${BUNDLE_TEXT_MAX_CHARACTERS} characters.`,
      },
    );
    return [name, checked];
  });
  return Object.fromEntries(fields);
}

function textsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  return Object.values(value).flatMap(textsIn);
}
