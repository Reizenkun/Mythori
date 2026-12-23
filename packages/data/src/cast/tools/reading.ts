import type { CastReading, CastRounds, CastVerdict, CastVotes } from '../types/cast.ts';
import { numbered, verifiedCast } from './evidence.ts';
import { castVerdict, noVotes, withVote } from './verdict.ts';

/** Characters in one question: a game with a large cast takes a few. */
const BATCH = 15;

/** A character still being read: the portion to read next, and what the earlier ones showed. */
interface Open {
  reading: CastReading;
  at: number;
  votes: CastVotes;
}

/**
 * Reads every character portion by portion, all those still open in one round of questions, until
 * each one's lines settle (verdict.ts). A question without an answer that can be read ends the
 * reading of its characters. `stopped` says that a question ended the whole reading: the
 * characters still open then have no verdict and are not told as unread.
 */
export async function readCast(
  readings: CastReading[],
  rounds: CastRounds,
): Promise<{ stopped: boolean }> {
  // The reading outlives many waits: what the caller does to its list meanwhile changes nothing.
  let open: Open[] = structuredClone(readings).map((reading) => ({
    reading,
    at: 0,
    votes: noVotes(),
  }));
  while (open.length > 0) {
    const next: Open[] = [];
    for (let i = 0; i < open.length; i += BATCH) {
      const batch = open.slice(i, i + BATCH);
      const stillOpen = await readPortion(batch, rounds);
      if (stillOpen === null) {
        return { stopped: true };
      }
      next.push(...stillOpen);
    }
    open = next;
  }
  return { stopped: false };
}

/** Asks one question about the next portion of each of `batch`: those to read on, or null at a stop. */
async function readPortion(batch: Open[], rounds: CastRounds): Promise<Open[] | null> {
  const asked = numbered(
    batch.map(({ reading, at }) => ({
      id: reading.id,
      names: reading.names,
      lines: reading.portions[at] ?? [],
    })),
  );
  const answer = await rounds.ask(asked);
  if (answer.kind === 'stop') {
    return null;
  }
  if (answer.kind === 'unread') {
    const names = batch.map(({ reading }) => reading.id);
    await rounds.settled(new Map(), names);
    return [];
  }
  const facts = verifiedCast(answer.output, asked);
  const verdicts = new Map<string, CastVerdict>();
  const stillOpen: Open[] = [];
  for (const { reading, at, votes } of batch) {
    const fact = facts.find(({ id }) => id === reading.id);
    const after = withVote(votes, fact);
    const verdict = castVerdict(after, { read: at + 1, total: reading.portions.length });
    if (verdict === null) {
      stillOpen.push({ reading, at: at + 1, votes: after });
    } else {
      verdicts.set(reading.id, verdict);
    }
  }
  await rounds.settled(verdicts, []);
  return stillOpen;
}
