import { describe, expect, test } from 'vitest';
import { foundIn } from '../../tools/check.ts';
import { standing } from '../../tools/standing.ts';
import type { CheckFacts, Standing } from '../../types/decisions.ts';
import type { TouchLine } from '../../types/touched.ts';

type Card = CheckFacts['characters'][number];

const OF_MINA = { subject: { factId: 'mina' } };
const GENDER: Standing = { question: 'character_gender', ...OF_MINA, language: null };
const NAME: Standing = { question: 'character_name', ...OF_MINA, language: 'ko' };
const CARD: Standing = {
  question: 'speaker_card',
  subject: { speakerId: 'guest' },
  language: null,
};

/** A card that says neither a gender nor a name. */
function card(id: string, sourceName: string, aliases: string[] = []): Card {
  return { id, sourceName, aliases, gender: null, isRole: false, names: {} };
}

/** The facts of a project into one language: the card of ミナ, and one whose name holds hers. */
function factsOf(given: Partial<CheckFacts> = {}): CheckFacts {
  return {
    languages: ['ko'],
    scenes: [],
    speakers: [{ id: 'guest', designation: '客' }],
    characters: [card('mina', 'ミナ', ['みーちゃん']), card('minato', 'ミナト')],
    terms: [],
    narrators: [],
    ...given,
  };
}

/** A line of the narration when it has no speaker, and of the dialogue when it has one. */
function line(id: string, source: string, fields: Partial<TouchLine> = {}): TouchLine {
  const { speaker = null } = fields;
  return {
    id,
    sceneId: null,
    kind: speaker === null ? 'narration' : 'dialogue',
    speakerState: speaker === null ? 'none' : 'named',
    speaker,
    source,
    speakerDisplay: null,
    ...fields,
  };
}

const SAID = line('said', 'おはよう。', { speaker: 'ミナ' });

describe('a question about a card', () => {
  test('is found with the lines the character says and those that name it', async () => {
    const lines = [
      line('names her', 'ミナが来た。'),
      SAID,
      line('of nobody', '海は静かだ。'),
      line("in another's name", 'ミナトが来た。'),
      line('names her otherwise', 'みーちゃんが来た。'),
    ];
    const lineIds = ['names her', 'said', 'names her otherwise'];
    expect(await foundIn([GENDER, NAME], factsOf(), lines)).toEqual([
      { ...GENDER, lineIds },
      { ...NAME, lineIds },
    ]);
  });

  test('is not found while the lines only name the character', async () => {
    const lines = [line('names her', 'ミナが来た。'), line('of nobody', '海は静かだ。')];
    expect(await foundIn([GENDER, NAME], factsOf(), lines)).toEqual([]);
  });

  test('of its gender is about its titles and the scenes it narrates too, of its name not', async () => {
    const title = { source: '船長', termKind: 'person', targets: {}, forms: {} } as const;
    const everywhere = { firstSceneId: null, lastSceneId: null };
    const facts = factsOf({
      terms: [
        { id: 'title', ...title, bearers: [{ characterId: 'mina', ...everywhere }] },
        { id: 'longer', ...title, source: '船長室', termKind: 'place', bearers: [] },
        { id: "another's", ...title, source: '隊長', bearers: [] },
      ],
      narrators: [
        { sceneId: 'hers', person: 'first', characterId: 'mina' },
        { sceneId: "nobody's", person: 'third', characterId: null },
      ],
    });
    const lines = [
      SAID,
      line('holds her title', '船長はどこだ。'),
      line('holds a longer term', '船長室へ行け。'),
      line("holds another's title", '隊長はどこだ。'),
      line('she narrates', '朝だった。', { sceneId: 'hers' }),
      line('nobody narrates', '夜だった。', { sceneId: "nobody's" }),
    ];
    expect(await foundIn([GENDER, NAME], facts, lines)).toEqual([
      { ...GENDER, lineIds: ['said', 'holds her title', 'she narrates'] },
      { ...NAME, lineIds: ['said'] },
    ]);
  });
});

test('a speaker with no card is found with the lines he says, and not when he says none', async () => {
  const lines = [SAID, line('names him', '客が来た。'), line('his', 'やあ。', { speaker: '客' })];
  expect(await foundIn([CARD], factsOf(), lines)).toEqual([{ ...CARD, lineIds: ['his'] }]);
  expect(await foundIn([CARD], factsOf(), lines.slice(0, 2))).toEqual([]);
});

test('every question the facts leave open has a rule for its lines', async () => {
  const facts = factsOf();
  const candidates = standing(facts);
  const lines = ['ミナ', 'ミナト', '客'].map((speaker) => line(speaker, '…', { speaker }));
  const found = await foundIn(candidates, facts, lines);
  expect(found.map(({ lineIds: _, ...question }) => question)).toEqual(candidates);
});

test('a question no rule knows the lines of is an error, not one left out', async () => {
  // Typed over: the type has only the questions that are asked.
  const unknown: Standing = { ...GENDER, question: 'term_bearer' as never };
  await expect(foundIn([unknown], factsOf(), [SAID])).rejects.toThrow('term_bearer');
});

describe('a pass over many lines', () => {
  const many = () =>
    Array.from({ length: 5000 }, (_, index) => line(`${index}`, 'おはよう。', { speaker: 'ミナ' }));

  test('lets other work of the process have its turn before it ends', async () => {
    let isEnded = false;
    const other = new Promise<boolean>((resolve) => {
      setImmediate(() => resolve(isEnded));
    });
    const pass = foundIn([GENDER], factsOf(), many()).then((found) => {
      isEnded = true;
      return found;
    });
    expect(await other).toBe(false);
    expect((await pass)[0]?.lineIds).toHaveLength(5000);
  });

  test('is of what it was given, though the caller changes it meanwhile', async () => {
    const candidate = structuredClone(GENDER);
    const [candidates, facts, lines] = [[candidate], factsOf(), many()];
    const pass = foundIn(candidates, facts, lines);
    Object.assign(candidate.subject, { factId: 'minato' });
    for (const given of lines) {
      given.speaker = '客';
    }
    lines.splice(0);
    facts.characters.splice(0);
    candidates.splice(0);
    const [found, ...others] = await pass;
    expect(others).toEqual([]);
    expect(found).toMatchObject(GENDER);
    expect(found?.lineIds).toHaveLength(5000);
  });
});
