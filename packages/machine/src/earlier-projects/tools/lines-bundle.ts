import { LINES_BUNDLE_FORMAT } from '@mythori/shared/contract/project-bundle.ts';
import type { EarlierEdge, EarlierLine, EarlierProject, EarlierRows } from '../types/earlier.ts';
import type { MappedCounts } from '../types/earlier-read.ts';
import type { VersionSource } from '../types/version-source.ts';
import { EarlierRefusal } from './refusal.ts';
import { otherForm, storedTexts } from './stored-json.ts';
import { sourcesOf } from './version-source.ts';
import { placesOf } from './window-of.ts';

const SKIPPED = 'skipped';
const MERGED = 'merged';
const APPROVED = 'approved';
const ORIGINAL_CHANGED = 'source';
const CLOSED_AS_KEY = 'key';

const EDGES_TABLE = 'app_scene_edges';
const HUMAN_SOURCE = 'user';

interface EdgeForm {
  source: string;
  confidence: string;
  confirmed: number;
  said: { origin: string; confidence: string | null; answer: string | null };
}

// Three columns of an edge tell one thing together. In an adapter's row the mark of confirmation
// repeats that the adapter is certain; in a human's row the two others are his answer, and without
// the mark a certain one says that there is no such step.
const EDGE_FORMS: readonly EdgeForm[] = [
  {
    source: 'extractor',
    confidence: 'certain',
    confirmed: 1,
    said: { origin: 'adapter', confidence: 'certain', answer: null },
  },
  {
    source: 'extractor',
    confidence: 'inferred',
    confirmed: 0,
    said: { origin: 'adapter', confidence: 'inferred', answer: null },
  },
  {
    source: HUMAN_SOURCE,
    confidence: 'certain',
    confirmed: 1,
    said: { origin: 'human', confidence: null, answer: 'confirmed' },
  },
  {
    source: HUMAN_SOURCE,
    confidence: 'certain',
    confirmed: 0,
    said: { origin: 'human', confidence: null, answer: 'rejected' },
  },
  {
    source: HUMAN_SOURCE,
    confidence: 'inferred',
    confirmed: 0,
    said: { origin: 'human', confidence: null, answer: 'not_known' },
  },
];

/** The newest entry of each line's history, by the line's id: the largest id, not the last time. */
type NewestEntries = ReadonlyMap<string, { id: number; text: string; source: VersionSource }>;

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
  refuseDisagreeing(lines, newest);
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
  const marks = marksOf(lines, newest);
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
  const newest = new Map<string, { id: number; text: string; source: VersionSource }>();
  for (const [index, { id, lineUid, text }] of rows.revisions.entries()) {
    const source = sources[index];
    if (source !== undefined) {
      newest.set(lineUid, { id, text, source });
    }
  }
  return newest;
}

// Who cleared or changed a translation without an entry, the file does not tell.
function refuseDisagreeing(lines: readonly EarlierLine[], newest: NewestEntries): void {
  const found = { other: 0, cleared: 0, unexplained: 0 };
  for (const { uid, translation } of lines) {
    const text = newest.get(uid)?.text ?? null;
    if (translation === text) {
      continue;
    }
    if (translation === null) {
      found.cleared += 1;
    } else if (text === null) {
      found.unexplained += 1;
    } else {
      found.other += 1;
    }
  }
  if (found.other + found.cleared + found.unexplained > 0) {
    throw new EarlierRefusal(
      'history_disagrees',
      `the history of some lines does not end with their translation: ${found.other} have another text there, ${found.cleared} have a history and no translation, ${found.unexplained} have a translation and no history`,
    );
  }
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
  const read = edges.map((edge) => ({ edge, said: saidBy(edge) }));
  const carried = read.filter(
    ({ edge }) => sceneKeys.has(edge.fromKey) && sceneKeys.has(edge.toKey),
  );
  const answersOf = (answer: string) => carried.filter(({ said }) => said.answer === answer).length;
  return {
    edges: carried.map(({ edge, said }) => ({
      key: String(edge.id),
      from: edge.fromKey,
      to: edge.toKey,
      kind: edge.kind,
      viaLineKey: isLineGone(edge) ? null : edge.viaLineUid,
      condition: edge.condition,
      ...said,
    })),
    counts: {
      edgesOfMissingScenes: edges.length - carried.length,
      edgesWithLineGone: carried.filter(({ edge }) => isLineGone(edge)).length,
      edgeAnswers: {
        confirmed: answersOf('confirmed'),
        rejected: answersOf('rejected'),
        notKnown: answersOf('not_known'),
      },
    },
  };
}

function saidBy(edge: EarlierEdge): EdgeForm['said'] {
  const { id, source, confidence, confirmed } = edge;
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
  return form.said;
}

// The earlier generation keeps one answer for a way. Of two, nothing tells which one holds.
function refuseSecondAnswer(edges: readonly EarlierEdge[]): void {
  const answered = new Map<string, number>();
  for (const { id, fromKey, toKey, source } of edges) {
    if (source !== HUMAN_SOURCE) {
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
      canJoinNext: line.mergeableWithNext === 1,
      barrierAfter: line.barrierAfter,
      canBlank: line.canBlank === 1,
      maxBytes: line.maxBytes,
      notTranslatedReason: line.phase === SKIPPED ? CLOSED_AS_KEY : null,
      translation: line.translation,
    };
  });
}

/** One for each entry of the history, in the order of their old ids; none is made up. */
function versionsOf(
  { lines, revisions }: EarlierRows,
  sources: readonly VersionSource[],
  newest: NewestEntries,
): object[] {
  const changedLines = new Set(lines.filter(isOriginalChanged).map(({ uid }) => uid));
  return revisions.map(({ id, lineUid, text, createdAt }, index) => {
    const isNewest = newest.get(lineUid)?.id === id;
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
  | 'madeByRun'
  | 'undoneToModel'
  | 'undoneToHuman'
  | 'approvedWithModelMark'
>;

function marksOf(lines: readonly EarlierLine[], newest: NewestEntries): Marks {
  const marked = lines.flatMap(({ uid, review }) => {
    const entry = newest.get(uid);
    return entry === undefined ? [] : [{ ...entry.source, isApproved: review === APPROVED }];
  });
  const count = (isCounted: (line: (typeof marked)[number]) => boolean) =>
    marked.filter(isCounted).length;
  return {
    human: count((line) => line.changedBy === 'human'),
    acceptedProposal: count((line) => line.making === 'proposal'),
    otherOnHumanWord: count(
      (line) => line.changedBy === 'on_human_word' && line.making !== 'proposal',
    ),
    madeByRun: count((line) => line.making === 'run'),
    undoneToModel: count((line) => line.making === 'undo' && line.changedBy === 'model'),
    undoneToHuman: count((line) => line.making === 'undo' && line.changedBy === 'human'),
    approvedWithModelMark: count((line) => line.isApproved && line.changedBy === 'model'),
  };
}
