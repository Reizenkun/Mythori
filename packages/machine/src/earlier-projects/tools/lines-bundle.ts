import { LINES_BUNDLE_FORMAT } from '@mythori/shared/contract/project-bundle.ts';
import type {
  EarlierEdge,
  EarlierLine,
  EarlierProject,
  EarlierRevision,
  EarlierRows,
} from '../types/earlier.ts';
import type { MappedCounts } from '../types/earlier-read.ts';
import type { VersionSource } from '../types/version-source.ts';
import { cut, EarlierRefusal } from './refusal.ts';
import { otherForm, storedTexts } from './stored-json.ts';
import { sourcesOf } from './version-source.ts';
import { placesOf } from './window-of.ts';

const SKIPPED = 'skipped';
const MERGED = 'merged';
const APPROVED = 'approved';
const ORIGINAL_CHANGED = 'source';
const CLOSED_AS_KEY = 'key';

const DISAGREEING_NAMED = 5;
const SCENE_KEY_CHARACTERS = 60;

const EDGES_TABLE = 'app_scene_edges';
const BY_USER = 'user';

interface EdgeForm {
  source: string;
  confidence: string;
  confirmed: number;
  /** Null for a finding of the adapter. */
  answer: string | null;
}

// Three columns of an edge tell one thing together. In an adapter's row the mark of confirmation
// repeats that the adapter is certain; in a human's row the two others are his answer, and without
// the mark a certain one says that there is no such step.
const EDGE_FORMS: readonly EdgeForm[] = [
  { source: 'extractor', confidence: 'certain', confirmed: 1, answer: null },
  { source: 'extractor', confidence: 'inferred', confirmed: 0, answer: null },
  { source: BY_USER, confidence: 'certain', confirmed: 1, answer: 'confirmed' },
  { source: BY_USER, confidence: 'certain', confirmed: 0, answer: 'rejected' },
  { source: BY_USER, confidence: 'inferred', confirmed: 0, answer: 'not_known' },
];

/** The newest entry of each line's history, by the line's id: the largest id, not the last time. */
type NewestEntries = ReadonlyMap<string, { entry: EarlierRevision; source: VersionSource }>;

interface MappedEdges {
  edges: object[];
  counts: Pick<MappedCounts, 'edgesOfMissingScenes' | 'edgesWithLineGone' | 'edgeAnswers'>;
}

interface MappedProject {
  /** Not checked yet: the file may hold what the bundle's schema does not take. */
  bundle: unknown;
  mapped: MappedCounts;
}

/**
 * Makes the bundle of a project's lines from the rows of the file. It guesses nothing: a project
 * whose rows can be read in two ways is refused whole.
 */
export function linesBundleOf(rows: EarlierRows): MappedProject {
  const { project, lines } = rows;
  if (project === null) {
    throw new EarlierRefusal('no_project', 'the file holds no project of this id: check the id');
  }
  refuseMerged(lines);
  const history = sourcesOf(rows);
  const newest = newestEntries(rows, history.sources);
  refuseDisagreeing(rows, newest);
  const { places, placeOfLine, counts: placeCounts } = placesOf(rows);
  const { edges, counts: edgeCounts } = edgesOf(rows);
  const { entrySceneKey, entryScene } = entrySceneOf(rows, project);
  const bundle = {
    format: LINES_BUNDLE_FORMAT,
    // With its time: a project made again under the id of a removed one is another project.
    mark: `${project.id}:${project.createdAt}`,
    project: projectOf(project),
    places,
    scenes: rows.scenes.map(({ key, file, title, generatedTitle }) => {
      return { key, file, title, givenTitle: generatedTitle };
    }),
    edges,
    entrySceneKey,
    lines: linesOf(rows, placeOfLine),
    versions: versionsOf(rows, history.sources, newest),
  };
  const marks = marksOf(rows, history.sources, newest);
  const mapped = { ...marks, ...placeCounts, ...edgeCounts, ...history.counts, entryScene };
  return { bundle, mapped };
}

// The first line of a join holds the text of all, and the others kept their own: both would show.
function refuseMerged(lines: readonly EarlierLine[]): void {
  const merged = lines.filter((line) => line.phase === MERGED).length;
  if (merged > 0) {
    throw new EarlierRefusal(
      'merged_lines',
      `${merged} lines were joined into others, and their texts would be shown twice: undo the joins in the program the file belongs to and start again`,
    );
  }
}

function newestEntries(rows: EarlierRows, sources: readonly VersionSource[]): NewestEntries {
  const newest = new Map<string, { entry: EarlierRevision; source: VersionSource }>();
  for (const [index, entry] of rows.revisions.entries()) {
    const source = sources[index];
    if (source !== undefined) {
      newest.set(entry.lineUid, { entry, source });
    }
  }
  return newest;
}

// Who cleared or changed a translation without an entry, the file does not tell.
function refuseDisagreeing(rows: EarlierRows, newest: NewestEntries): void {
  const lastText = ({ uid }: EarlierLine) => newest.get(uid)?.entry.text ?? null;
  const found = rows.lines.filter((line) => line.translation !== lastText(line));
  if (found.length === 0) {
    return;
  }
  const cleared = found.filter((line) => line.translation === null).length;
  const unexplained = found.filter((line) => lastText(line) === null).length;
  const other = found.length - cleared - unexplained;
  const named = found.slice(0, DISAGREEING_NAMED).map((line) => placeInScene(line, rows));
  const wayOut =
    cleared === 0
      ? ''
      : '. In the program the file belongs to, return those of them that are closed as keys to translation, translate the lines without a translation again, and start again';
  throw new EarlierRefusal(
    'history_disagrees',
    `the history of some lines does not end with their translation: ${other} have another text there, ${cleared} have a history and no translation, ${unexplained} have a translation and no history. The first of them: ${named.join(', ')}${wayOut}`,
  );
}

function placeInScene(line: EarlierLine, { lines, scenes }: EarlierRows): string {
  const n = lines.filter(({ sceneId }) => sceneId === line.sceneId).indexOf(line) + 1;
  const scene = scenes.find(({ id }) => id === line.sceneId);
  const inScene =
    scene === undefined
      ? 'a scene that is gone'
      : `the scene ${cut(scene.key, SCENE_KEY_CHARACTERS)}`;
  return `line ${n} of ${inScene}`;
}

/** The scene the file names, never the first one in its place. */
function entrySceneOf(
  { scenes }: EarlierRows,
  { graphEntry }: EarlierProject,
): { entrySceneKey: string | null; entryScene: MappedCounts['entryScene'] } {
  if (graphEntry === null) {
    return { entrySceneKey: null, entryScene: 'not_named' };
  }
  const scene = scenes.find(({ key }) => key === graphEntry);
  if (scene === undefined) {
    return { entrySceneKey: null, entryScene: 'no_such_scene' };
  }
  return { entrySceneKey: scene.key, entryScene: 'named' };
}

function projectOf({ name, sourceLang, targetLang, createdAt }: EarlierProject): object {
  return {
    name,
    kind: 'game_extraction',
    sourceLanguage: sourceLang,
    targetLanguage: targetLang,
    // The earlier generation wrote its notes in the language it translated into.
    notesLanguage: targetLang,
    createdAt,
  };
}

/** Every edge between two scenes of the project; one of a scene that is gone is counted alone. */
function edgesOf({ edges, scenes, lines }: EarlierRows): MappedEdges {
  refuseSecondAnswer(edges);
  const sceneKeys = new Set(scenes.map(({ key }) => key));
  const lineUids = new Set(lines.map(({ uid }) => uid));
  const isLineGone = ({ viaLineUid }: EarlierEdge) =>
    viaLineUid !== null && !lineUids.has(viaLineUid);
  const read = edges.map((edge) => ({ edge, answer: answerIn(edge) }));
  const carried = read.filter(
    ({ edge }) => sceneKeys.has(edge.fromKey) && sceneKeys.has(edge.toKey),
  );
  const answered = (known: string) => carried.filter(({ answer }) => answer === known).length;
  return {
    edges: carried.map(({ edge, answer }) => ({
      key: String(edge.id),
      from: edge.fromKey,
      to: edge.toKey,
      kind: edge.kind,
      viaLineKey: isLineGone(edge) ? null : edge.viaLineUid,
      condition: edge.condition,
      origin: answer === null ? 'adapter' : 'human',
      confidence: answer === null ? edge.confidence : null,
      answer,
    })),
    counts: {
      edgesOfMissingScenes: edges.length - carried.length,
      edgesWithLineGone: carried.filter(({ edge }) => isLineGone(edge)).length,
      edgeAnswers: {
        confirmed: answered('confirmed'),
        rejected: answered('rejected'),
        notKnown: answered('not_known'),
      },
    },
  };
}

/** What a human answered about the step; null when the row is a finding of the adapter. */
function answerIn({ id, source, confidence, confirmed }: EarlierEdge): string | null {
  const ofSource = EDGE_FORMS.filter((form) => form.source === source);
  if (ofSource.length === 0) {
    throw otherForm({ table: EDGES_TABLE, column: 'source', id });
  }
  const ofConfidence = ofSource.filter((form) => form.confidence === confidence);
  if (ofConfidence.length === 0) {
    throw otherForm({ table: EDGES_TABLE, column: 'confidence', id });
  }
  const form = ofConfidence.find((known) => known.confirmed === confirmed);
  if (form === undefined) {
    throw otherForm({ table: EDGES_TABLE, column: 'confirmed', id });
  }
  return form.answer;
}

// The earlier generation keeps one answer for a way. Of two, nothing tells which one holds.
function refuseSecondAnswer(edges: readonly EarlierEdge[]): void {
  const answered = new Map<string, number>();
  for (const { id, fromKey, toKey, source } of edges) {
    if (source !== BY_USER) {
      continue;
    }
    const way = JSON.stringify([fromKey, toKey]);
    const first = answered.get(way);
    if (first !== undefined) {
      throw new EarlierRefusal(
        'not_this_format',
        `the table ${EDGES_TABLE} holds two answers of a human about the way from one scene to another, in the rows ${first} and ${id}, and the program's earlier generation keeps one`,
      );
    }
    answered.set(way, id);
  }
}

function linesOf({ lines, scenes }: EarlierRows, placeOfLine: readonly string[]): object[] {
  const sceneOfId = new Map(scenes.map((scene) => [scene.id, scene]));
  return lines.map((line, index) => {
    const scene = sceneOfId.get(line.sceneId);
    return {
      key: line.uid,
      sceneKey: scene?.key,
      file: scene?.file,
      locator: line.locator,
      kind: line.kind,
      place: placeOfLine[index],
      speaker: line.speakerId,
      speakerDisplay: line.speakerDisplay,
      source: line.source,
      tokens: storedTexts(line.tokens, { table: 'app_lines', column: 'tokens', id: line.uid }),
      voice: line.voice,
      label: line.label,
      commandSignature: line.cmdSig,
      canJoinNext: isSet(line.mergeableWithNext, 'mergeable_with_next', line.uid),
      barrierAfter: line.barrierAfter,
      canBlank: isSet(line.canBlank, 'can_blank', line.uid),
      maxBytes: line.maxBytes,
      notTranslatedReason: line.phase === SKIPPED ? CLOSED_AS_KEY : null,
      translation: line.translation,
    };
  });
}

function isSet(flag: number, column: string, uid: string): boolean {
  if (flag !== 0 && flag !== 1) {
    throw otherForm({ table: 'app_lines', column, id: uid });
  }
  return flag === 1;
}

/** One for each entry of the history, in the order of their old ids; none is made up. */
function versionsOf(
  { lines, revisions }: EarlierRows,
  sources: readonly VersionSource[],
  newest: NewestEntries,
): object[] {
  const changedLines = new Set(lines.filter(isOriginalChanged).map(({ uid }) => uid));
  return revisions.map(({ id, lineUid, text, createdAt }, index) => {
    const isNewest = newest.get(lineUid)?.entry.id === id;
    return {
      key: String(id),
      lineKey: lineUid,
      text,
      changedBy: sources[index]?.changedBy,
      modelId: sources[index]?.modelId,
      reason: sources[index]?.reason,
      // The file tells it of a line's newest text alone.
      isByCurrentOriginal: isNewest && !changedLines.has(lineUid) ? true : null,
      createdAt,
    };
  });
}

function isOriginalChanged({ uid, stale }: EarlierLine): boolean {
  const marks = storedTexts(stale, { table: 'app_lines', column: 'stale', id: uid });
  return marks.includes(ORIGINAL_CHANGED);
}

type Marks = Pick<
  MappedCounts,
  | 'human'
  | 'acceptedProposal'
  | 'otherOnHumanWord'
  | 'userLastOnWord'
  | 'putBackInDoubt'
  | 'madeByRun'
  | 'undoneToModel'
  | 'undoneToHuman'
  | 'approvedWithModelMark'
  | 'modelAfterHuman'
>;

// By how an entry came to be, never by its origin: the report holds these against the file's own
// counts by origin, and a form read wrongly shows there only when it is in none of them.
function marksOf(
  { lines, revisions }: EarlierRows,
  sources: readonly VersionSource[],
  newest: NewestEntries,
): Marks {
  const notByModel = revisions.filter((_, index) => sources[index]?.changedBy !== 'model');
  const onceByHuman = new Set(notByModel.map(({ lineUid }) => lineUid));
  const marked = lines.flatMap(({ uid, review }) => {
    const last = newest.get(uid);
    const line = { isApproved: review === APPROVED, isOnceByHuman: onceByHuman.has(uid) };
    return last === undefined ? [] : [{ ...last.source, ...line }];
  });
  const count = (isCounted: (line: (typeof marked)[number]) => boolean) =>
    marked.filter(isCounted).length;
  return {
    human: count((line) => line.changedBy === 'human'),
    acceptedProposal: count((line) => line.making === 'proposal'),
    otherOnHumanWord: count(
      ({ changedBy, making }) =>
        changedBy === 'on_human_word' && making !== 'proposal' && making !== 'doubt',
    ),
    userLastOnWord: count((line) => line.making === 'join'),
    putBackInDoubt: count((line) => line.making === 'doubt'),
    madeByRun: count((line) => line.making === 'run'),
    undoneToModel: count((line) => line.making === 'undo' && line.changedBy === 'model'),
    undoneToHuman: count((line) => line.making === 'undo' && line.changedBy === 'human'),
    approvedWithModelMark: count((line) => line.isApproved && line.changedBy === 'model'),
    modelAfterHuman: count((line) => line.isOnceByHuman && line.changedBy === 'model'),
  };
}
