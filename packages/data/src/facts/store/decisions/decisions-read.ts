import { decisionQuestion } from '@mythori/shared/schemas/project/decisions.ts';
import { and, asc, countDistinct, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../../database/index.ts';
import {
  characters,
  characterTranslations,
  decisionLines,
  decisions,
  projects,
  scenes,
  speakers,
  termBearers,
  terms,
  termTranslations,
} from '../../../database/index.ts';
import { missingForms } from '../../tools/term-forms.ts';
import type {
  DecisionGroup,
  DecisionGroups,
  DecisionRow,
  DecisionWindow,
  TitleBearer,
} from '../../types/decisions.ts';
import { countTranslated } from './decision-counts.ts';

const NEVER_CHECKED = { factsVersion: 0, checkedVersion: null, checkedAt: null };

/**
 * The open decisions of the project, counted by question and language, with the version of its
 * facts and that of the last check. A project that is not there has none.
 */
export function readDecisionGroups(db: Database, projectId: string): Promise<DecisionGroups> {
  return inOneSnapshot(db, async (transaction) => {
    const [project] = await transaction
      .select({
        factsVersion: projects.factsVersion,
        checkedVersion: projects.factsCheckedVersion,
        checkedAt: projects.factsCheckedAt,
      })
      .from(projects)
      .where(eq(projects.id, projectId));
    return { ...(project ?? NEVER_CHECKED), groups: await readGroups(transaction, projectId) };
  });
}

/**
 * The decisions of the window, those about the most lines first, and how many the group has. The
 * places of the window are counted in that order, from 0.
 */
export function readDecisionRows(
  db: Database,
  { projectId, question, language, ...view }: DecisionWindow,
): Promise<{ rows: DecisionRow[]; total: number }> {
  const isOfGroup = and(
    eq(decisions.projectId, projectId),
    eq(decisions.state, 'open'),
    eq(decisions.question, question),
    language === null ? isNull(decisions.language) : eq(decisions.language, language),
  );
  return inOneSnapshot(db, async (transaction) => {
    const rows = await selectRows(transaction, isOfGroup, view);
    const translated = await countTranslated(
      transaction,
      rows.map(({ id }) => id),
    );
    const bearersOf = await readTitleBearers(
      transaction,
      rows.flatMap(({ word }) => word?.id ?? []),
    );
    return {
      rows: rows.map(({ card, name, speaker, word, target, forms, scene, ...decision }) => ({
        ...decision,
        languages: translated.get(decision.id) ?? [],
        ...(card && { character: { ...card, name } }),
        ...(speaker && { speaker }),
        ...(word && { term: titleOf({ ...word, target }, bearersOf(word.id), forms) }),
        ...(scene && { scene }),
      })),
      total: await transaction.$count(decisions, isOfGroup),
    };
  });
}

/** The decisions of the condition in the window of places, each beside what it is about. */
async function selectRows(
  transaction: Transaction,
  condition: SQL | undefined,
  { viewLanguage, from, to }: Pick<DecisionWindow, 'viewLanguage' | 'from' | 'to'>,
) {
  const lines = transaction
    .$count(decisionLines, eq(decisionLines.decisionId, decisions.id))
    .as('line_count');
  const [ofCard, ofTerm] = [characterTranslations, termTranslations];
  return await transaction
    .select({
      id: decisions.id,
      question: decisions.question,
      language: decisions.language,
      lines,
      card: {
        id: characters.id,
        sourceName: characters.sourceName,
        gender: characters.gender,
        isRole: characters.isRole,
      },
      name: ofCard.name,
      speaker: { id: speakers.id, designation: speakers.designation },
      word: { id: terms.id, source: terms.source },
      target: ofTerm.target,
      forms: ofTerm.forms,
      scene: {
        id: scenes.id,
        key: scenes.key,
        title: sql<string | null>`coalesce(${scenes.givenTitle}, ${scenes.title})`,
      },
    })
    .from(decisions)
    .leftJoin(characters, eq(characters.id, decisions.factId))
    .leftJoin(ofCard, and(eq(ofCard.characterId, characters.id), eq(ofCard.language, viewLanguage)))
    .leftJoin(speakers, eq(speakers.id, decisions.speakerId))
    .leftJoin(terms, eq(terms.id, decisions.factId))
    .leftJoin(ofTerm, and(eq(ofTerm.termId, terms.id), eq(ofTerm.language, viewLanguage)))
    .leftJoin(scenes, eq(scenes.id, decisions.sceneId))
    .where(condition)
    .orderBy(desc(lines), asc(decisions.id))
    .offset(from)
    .limit(to - from);
}

type Title = NonNullable<DecisionRow['term']>;

function titleOf(
  word: Pick<Title, 'id' | 'source' | 'target'>,
  bearers: TitleBearer[],
  forms: typeof termTranslations.$inferSelect.forms | null,
): Title {
  const genders = bearers.map(({ gender }) => gender);
  return { ...word, bearers, missingForms: missingForms(genders, forms ?? {}) };
}

/** Reads what gives the bearers of a term, by its id: each once, by their names. */
async function readTitleBearers(
  transaction: Transaction,
  termIds: readonly string[],
): Promise<(termId: string) => TitleBearer[]> {
  const { id: characterId, sourceName, gender } = characters;
  // A card in several stretches of scenes has a row for each.
  const rows = await transaction
    .selectDistinct({ termId: termBearers.termId, characterId, sourceName, gender })
    .from(termBearers)
    .innerJoin(characters, eq(characterId, termBearers.characterId))
    .where(inArray(termBearers.termId, [...termIds]))
    .orderBy(asc(sourceName));
  const byTerm = Map.groupBy(rows, ({ termId }) => termId);
  return (termId) => (byTerm.get(termId) ?? []).map(({ termId: _, ...bearer }) => bearer);
}

/** One snapshot for the reads: a change or a check between two of them would not fit. */
function inOneSnapshot<Read>(
  db: Database,
  read: (transaction: Transaction) => Promise<Read>,
): Promise<Read> {
  return db.transaction(read, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

/** The groups in the order the program has the questions in, those of a language by its tag. */
async function readGroups(transaction: Transaction, projectId: string): Promise<DecisionGroup[]> {
  const place = sql`array_position(${sql.param(decisionQuestion.options)}::text[], ${decisions.question})`;
  return await transaction
    .select({
      question: decisions.question,
      language: decisions.language,
      open: countDistinct(decisions.id),
      lines: countDistinct(decisionLines.lineId),
    })
    .from(decisions)
    .leftJoin(decisionLines, eq(decisionLines.decisionId, decisions.id))
    .where(and(eq(decisions.projectId, projectId), eq(decisions.state, 'open')))
    .groupBy(decisions.question, decisions.language)
    .orderBy(place, asc(decisions.language));
}
