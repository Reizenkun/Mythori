import { z } from 'zod';

// Contract between the app and an engine adapter written by the coding agent.
// The agent sees it as JSON Schema (see toJsonSchemas) and must produce
// `adapter.json` and `extracted.json` that pass these schemas.

export const lineKind = z.enum(['dialogue', 'narration', 'choice', 'name', 'system']);
export type LineKind = z.infer<typeof lineKind>;

export const barrier = z.enum(['voice', 'command', 'choice', 'speaker', 'event']);

const font = z.object({
  file: z
    .string()
    .nullable()
    .describe(
      "The patch's own font under fonts/, which the patch installs; on Windows only, an installed Windows font's path (C:/Windows/Fonts/msgothic.ttc) when the game keeps its font",
    ),
  gameFont: z
    .boolean()
    .optional()
    .describe(
      "True when file is a copy of the game's own font, kept only to measure lines with: the patch does not install it, and the game draws what this face lacks with its other fonts",
    ),
  family: z
    .string()
    .optional()
    .describe('The face name the game asks for: a family name inside file'),
  charset: z
    .number()
    .int()
    .min(0)
    .max(255)
    .optional()
    .describe(
      "The lfCharSet the game asks for the font with, e.g. 204 Russian, 128 Shift-JIS, 0 ANSI; file's OS/2 code pages must include it",
    ),
  sizePx: z.number().positive(),
  tracking: z.number().default(0).describe('Extra advance per glyph in px, may be negative'),
});

const textWindow = z.object({
  kinds: z.array(lineKind).min(1),
  match: z
    .string()
    .min(1)
    .optional()
    .describe(
      'For a window that stands at one place of the game (a tip panel, a letter, an item card, a tab, a button plate): a JavaScript regular expression on the locators of the lines it shows, e.g. "^text/help/". A line of the window\'s kinds whose locator it matches takes this window before the window of its kind; when two patterns match a line, the window listed first takes it. Omitted: the window shows every line of its kinds that no pattern takes',
    ),
  widthPx: z.number().positive().nullable(),
  maxLines: z.number().int().positive().nullable(),
  maxCharsPerLine: z.number().int().positive().nullable().default(null),
  autoWrap: z.boolean().default(false).describe('True when the engine wraps text itself'),
  fit: z
    .enum(['wraps', 'clips', 'grows'])
    .optional()
    .describe(
      'What the place does with a text longer than it. wraps (omitted): a new row starts, by the engine (autoWrap) or at the lineBreak the app inserts. clips: each stored row is one row on the screen, and what runs past the width is cut off (a tip panel, a button plate, a tab): the app adds no rows. grows: the box grows with its text, as a speech bubble does, and no width limits it',
    ),
  wrapsAtWords: z
    .boolean()
    .default(false)
    .describe(
      'True only if the engine breaks lines at spaces. Japanese engines usually wrap at any character, which splits the words of a language written with spaces (Latin, Cyrillic, Korean); then the app inserts lineBreak itself',
    ),
  lineBreak: z
    .string()
    .nullable()
    .default(null)
    .describe('Token the engine uses for a manual line break'),
  pageBreak: z.string().nullable().default(null),
  maxBytes: z.number().int().positive().nullable().default(null),
  font: font.nullable().default(null),
  source: z.string().describe('Where these values were found, e.g. "Config.tjs:120"'),
});

// Installing is declarative so the app can back up every file it touches and
// undo the install exactly; the agent never writes into a game folder itself.
const installFile = z.object({
  from: z
    .string()
    .min(1)
    .describe(
      'File or folder to copy, relative to the workspace. Start it with a placeholder (<injectOutDir>, <patchFile>) so the same entry also installs the calibration patch; a folder is copied with everything in it',
    ),
  to: z
    .string()
    .min(1)
    .describe(
      'Destination relative to the game folder, e.g. "patch.xp3"; non-ASCII names are fine',
    ),
});

const adapterCommands = z.object({
  build: z
    .string()
    .nullable()
    .default(null)
    .describe(
      'e.g. "python scripts/pack.py --game <gameDir> --in <injectOutDir> --out <patchFile>"',
    ),
  install: z
    .string()
    .nullable()
    .default(null)
    .describe('Legacy, not run by the app: use installFiles and removeFiles'),
  uninstall: z
    .string()
    .nullable()
    .default(null)
    .describe('Legacy, not run by the app: the app restores its own backup'),
  launch: z.string().nullable().default(null),
  installFiles: z
    .array(installFile)
    .default([])
    .describe('Files the app copies into the test copy of the game after a build'),
  removeFiles: z
    .array(z.string().min(1))
    .default([])
    .describe(
      'Game files (relative to the game folder) the patched game must not have, e.g. a plugin the launcher cannot load',
    ),
});

// What the agent says of the game as a whole. Its judgement, not a measure: the
// schema check holds it against the extraction, and what the app shows follows
// the edges scene by scene, so a game that mixes a script with tables and talks
// picked by state gets a map for the one and a list for the rest.
export const gameClaim = z.object({
  genre: z
    .enum(['visual_novel', 'rpg', 'adventure', 'simulation', 'other'])
    .describe(
      'What the player does. Said for the user and the translators; how the app shows the text follows flow, not this',
    ),
  flow: z
    .enum(['script', 'state', 'mixed'])
    .describe(
      'How the game picks what it shows. script: text leads to other text through jumps, calls and choices the files hold. state: the game picks each piece by its state (time, place, who the player talks to, quest flags), and no text leads to another. mixed: a scripted story among such text',
    ),
  evidence: z
    .string()
    .min(1)
    .describe(
      'What in the files shows the flow, e.g. "dialogs.tbl records hold no jumps; dialogs start from startDialog in the scripts"',
    ),
  speakers: z
    .enum(['named', 'none'])
    .default('named')
    .describe(
      'Whether the game shows who speaks. named: a spoken line carries its speaker, read from where the game keeps the name (a name plate, a speaker command, a table of names). none: the game names no speaker anywhere and tells everything as prose',
    ),
  choices: z
    .enum(['present', 'none'])
    .default('present')
    .describe(
      'Whether a story that follows a script forks on what the player picks. present: every option is a line of kind choice with an edge of its own. none: the story never asks the player, as a kinetic novel. A game with flow "state" offers its options as menus, which are system lines, and is not held to this',
    ),
});

// Where the game keeps its images. Text drawn into them (menus, a name plate,
// signs) is no line: the user redraws it in an editor of his own, so every
// image is unpacked where he can open it, whether or not text shows on it.
const gameImages = z.object({
  from: z
    .array(z.string().min(1))
    .describe(
      "Every file or folder of the game folder, relative to it, that holds the game's images, with text on them or not: an archive, a folder of images, an image file. extract.py --game unpacks every image of them a browser does not show as it lies (packed in an archive, a texture) into unpacked/, at its path in the archive, as a PNG or another file a browser shows; commands.build puts the user's versions back. [] when the game holds no image",
    ),
  otherLanguages: z
    .array(z.string().min(1))
    .default([])
    .describe(
      'When the game keeps a set of images per language (a UI package per language): the sets of the languages other than the one the project translates from, left packed, since the user redraws that language\'s set, which from names. A path in the game folder, or one inside an archive of from: the archive\'s path, then the path in it ("data/ui.arc/lang_fr")',
    ),
});

export const adapterManifest = z.object({
  engine: z.string().min(1),
  game: gameClaim
    .optional()
    .describe(
      'What the game is and how it picks its text; the check holds this against the extraction',
    ),
  images: gameImages
    .optional()
    .describe(
      'Where the game keeps its images; the coverage check holds this against the game folder',
    ),
  scriptsDir: z
    .string()
    .min(1)
    .describe('Workspace-relative folder with the original script files that inject.py rewrites'),
  encoding: z.object({
    source: z.string().describe('Encoding of the original scripts, e.g. cp932'),
    target: z.string().describe('Encoding the injector writes, e.g. utf-16le'),
    bom: z.boolean().default(false),
    // The app looks a tunnel up by one code point and writes String.fromCodePoint of its value, which throws past this range.
    tunnel: z
      .record(z.string().regex(/^.$/su), z.number().int().min(0).max(0x10ffff))
      .optional()
      .describe(
        'Letters written as other codes of the target encoding that the patch font draws as them, as {letter: code point those bytes decode to}. The app writes each letter as its code, so byte limits, widths and the font check see what the game gets',
      ),
  }),
  controlTokens: z
    .array(
      z.object({
        name: z.string(),
        pattern: z.string().describe('JavaScript regular expression source'),
        policy: z.enum(['keep', 'drop', 'positional']),
        advancePx: z
          .number()
          .positive()
          .optional()
          .describe(
            "For a token the game draws as an icon or a button glyph: the room it takes in a row, in the units of the windows' font.sizePx (from the icon sheet or the font). Omitted: the token takes no room",
          ),
      }),
    )
    .default([]),
  bracketedText: z
    .array(z.string())
    .default([])
    .describe(
      'Words in brackets that the game shows the player as they are, brackets and all, and that only look like a tag (`<Quest Complete>`): JavaScript regular expression sources. A tag the game reads is a control token; the coverage check takes a match of these for text',
    ),
  windows: z.record(z.string(), textWindow),
  merge: z.object({
    supported: z
      .boolean()
      .describe(
        'True when inject.py handles lines sent with mergedInto (translations.schema.json)',
      ),
    tailStrategy: z
      .enum(['blank', 'remove'])
      .nullable()
      .describe(
        'How inject.py makes a line sent with mergedInto disappear: "remove" deletes it from the script; "blank" leaves it with empty text, and extract.py then emits no line for empty text. Read back, the line is gone either way',
      ),
  }),
  // Not `.prefault({})`: that fills the same values but shows the agent `"default": {}` instead of them.
  commands: adapterCommands.default(() => adapterCommands.parse({})),
});
export type AdapterManifest = z.infer<typeof adapterManifest>;
export type GameClaim = z.infer<typeof gameClaim>;
export type GameFlow = GameClaim['flow'];

export const extractedLine = z.object({
  locator: z
    .string()
    .min(1)
    .describe('Current position in the files, e.g. "scenario/chapter-1.txt:00020:0"'),
  kind: lineKind,
  speakerId: z
    .string()
    .nullable()
    .describe(
      'The speaker\'s name as the script writes it; for a speaker the script picks by code (a function, a number), the name that code shows, never the code. A speaker the game hides behind a mark ("???") gets an id of your own in words for who it is, one for each hidden person, and the mark goes into speakerDisplay',
    ),
  speakerDisplay: z
    .string()
    .nullable()
    .describe('Name shown to the reader when it differs, e.g. "？？？"'),
  voice: z.string().nullable().default(null),
  label: z
    .string()
    .nullable()
    .default(null)
    .describe(
      "The game's own key or id of this string where the files give one (a record key, a message id); the translator of a short label reads it",
    ),
  cmdSig: z.string().default('').describe('Short signature of the commands right before this line'),
  source: z.string(),
  tokens: z.array(z.string()).default([]),
  mergeableWithNext: z
    .boolean()
    .default(false)
    .describe(
      'True when this line and the next could be shown as one message: same speaker, nothing the engine executes between them',
    ),
  barrierAfter: barrier.nullable().default(null),
  canBlank: z
    .boolean()
    .default(false)
    .describe(
      'True when this line could be removed from the script (or emptied, for tailStrategy "blank") without breaking it: only such a line can be merged into the line before it',
    ),
  maxBytes: z.number().int().positive().nullable().default(null),
  otherLanguages: z
    .array(z.string())
    .optional()
    .describe(
      "The same text in the game's other languages, as the game keeps them for this very place (the French and Spanish of the same record, say): the place holds the widest of them, so the app measures its width by them. Never translated or written back. Omitted for a game that ships one language",
    ),
});
export type ExtractedLine = z.infer<typeof extractedLine>;

export const extractedScene = z.object({
  key: z
    .string()
    .min(1)
    .describe(
      "Stable scene key: the file, function, event, label or table the scene starts at; a scene is text the game keeps together, begins where the game's flow can arrive, and always has lines",
    ),
  file: z
    .string()
    .nullable()
    .default(null)
    .describe(
      'Path inside scriptsDir of the file this scene is stored in, when one file holds it; scenes of one file that follow each other straight are joined by the app',
    ),
  title: z
    .string()
    .nullable()
    .default(null)
    .describe(
      "The scene's own name as the game or its script gives it (a chapter title, a label or an event name), else null; never a note about the scene, the app names scenes without a title itself",
    ),
  group: z
    .string()
    .min(1)
    .nullish()
    .describe(
      "What this scene belongs to when no edge says in which order it plays: one event, one quest, one character's routine talk. Scenes of one file with the same group and no edges are one scene for the app, read together; an id the game's own naming gives is fine",
    ),
  lines: z.array(extractedLine),
});

export const sceneEdge = z.object({
  from: z.string(),
  to: z.string(),
  kind: z
    .enum(['jump', 'call', 'choice', 'fallthrough'])
    .describe('fallthrough: the game goes on to the next scene of the same file by itself'),
  confidence: z.enum(['certain', 'inferred']),
  viaLocator: z.string().nullable().default(null),
  condition: z
    .string()
    .nullable()
    .default(null)
    .describe(
      'What the step depends on (a flag, a variable); null for a step the game always takes',
    ),
});

export const extraction = z.object({
  scenes: z.array(extractedScene).min(1),
  graph: z.object({
    status: z.enum(['complete', 'partial', 'unknown']),
    entry: z.string().nullable(),
    edges: z.array(sceneEdge).default([]),
    routes: z
      .array(z.object({ id: z.string(), name: z.string(), scenes: z.array(z.string()) }))
      .default([]),
  }),
  characters: z
    .array(
      z.object({
        id: z.string().describe('The speakerId'),
        displayNames: z
          .array(z.string())
          .default([])
          .describe('Every name the game shows for this speaker'),
      }),
    )
    .default([]),
});
export type Extraction = z.infer<typeof extraction>;

// What the app hands to inject.py.
export const injectInput = z.object({
  lines: z.array(
    z.object({
      locator: z.string(),
      insertText: z.string(),
      mergedInto: z
        .string()
        .nullable()
        .default(null)
        .describe(
          'Set when this line was merged into the one before it: the locator of the first line of the merged run, which stays and carries the joined text as its own insertText. This line comes with an empty insertText and must be gone after injection (merge.tailStrategy in adapter.schema.json), so extract.py --scripts no longer reads it. null for every other line',
        ),
    }),
  ),
  names: z
    .record(z.string(), z.string())
    .describe('speakerDisplay (or speakerId when no display) → shown name'),
});
export type InjectInput = z.infer<typeof injectInput>;

export function toJsonSchemas() {
  return {
    'adapter.schema.json': z.toJSONSchema(adapterManifest, { io: 'input' }),
    'extracted.schema.json': z.toJSONSchema(extraction, { io: 'input' }),
    'translations.schema.json': z.toJSONSchema(injectInput, { io: 'input' }),
  };
}
