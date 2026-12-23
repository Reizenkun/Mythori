import { decisionQuestion } from '@mythori/shared/schemas/project/decisions.ts';
import { and, asc, countDistinct, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Database, Transaction } from '../../../database/index.ts';
import {
  characters,
  characterTranslations,
  decisionLines,
  decisions,
  projects,
  speakers,
} from '../../../database/index.ts';
import type {
  DecisionGroup,
  DecisionGroups,
  DecisionRow,
  DecisionWindow,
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
  { projectId, question, language, viewLanguage, from, to }: DecisionWindow,
): Promise<{ rows: DecisionRow[]; total: number }> {
  const isOfGroup = and(
    eq(decisions.projectId, projectId),
    eq(decisions.state, 'open'),
    eq(decisions.question, question),
    language === null ? isNull(decisions.language) : eq(decisions.language, language),
  );
  return inOneSnapshot(db, async (transaction) => {
    const lines = transaction
      .$count(decisionLines, eq(decisionLines.decisionId, decisions.id))
      .as('line_count');
    const rows = await transaction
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
        name: characterTranslations.name,
        speaker: { id: speakers.id, designation: speakers.designation },
      })
      .from(decisions)
      .leftJoin(characters, eq(characters.id, decisions.factId))
      .leftJoin(
        characterTranslations,
        and(
          eq(characterTranslations.characterId, characters.id),
          eq(characterTranslations.language, viewLanguage),
        ),
      )
      .leftJoin(speakers, eq(speakers.id, decisions.speakerId))
      .where(isOfGroup)
      .orderBy(desc(lines), asc(decisions.id))
      .offset(from)
      .limit(to - from);
    const translated = await countTranslated(
      transaction,
      rows.map(({ id }) => id),
    );
    return {
      rows: rows.map(({ card, name, speaker, ...decision }) => ({
        ...decision,
        languages: translated.get(decision.id) ?? [],
        ...(card && { character: { ...card, name } }),
        ...(speaker && { speaker }),
      })),
      total: await transaction.$count(decisions, isOfGroup),
    };
  });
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
