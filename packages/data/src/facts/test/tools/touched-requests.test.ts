import { describe, expect, test } from 'vitest';
import { promptFacts } from '../../../translation/tools/prompt-facts.ts';
import { sceneRequest } from '../../../translation/tools/scene-request.ts';
import { translatorUserPrompt } from '../../../translation/tools/translator-prompt.ts';
import type { RequestLine } from '../../../translation/types/translation.ts';
import { isTouched, touchesOf } from '../../tools/touched.ts';
import type { AddressView, CharacterView, TermView } from '../../types/facts.ts';
import type { ChangedFact, TouchLine } from '../../types/touched.ts';

// The touched lines are told by a rule of their own, and the translator's request is made by
// another: here the two are held against each other.

interface Facts {
  card: CharacterView;
  term: TermView;
  ofCard: AddressView;
  ofNarration: AddressView;
}

const OF_NOBODY = { gender: null, description: null, manner: null, note: null, humanFields: [] };
const OTHERS = ['Mirabel', 'Oren'].map((sourceName) => {
  return { ...OF_NOBODY, id: sourceName, sourceName, aliases: [], isSpeaker: true, name: null };
});
const MIRA = { source: 'Mira', aliases: ['Captain'] };
const VOICE = { speakerId: 'card', sourceName: MIRA.source };
const FACTS: Facts = {
  card: {
    id: 'card',
    sourceName: MIRA.source,
    aliases: MIRA.aliases,
    isSpeaker: true,
    gender: 'female',
    description: 'd',
    name: 'M',
    manner: 'm',
    note: 'n',
    humanFields: [],
  },
  term: { id: 'term', source: 'Tower', termKind: null, target: 'T', note: 'n', humanFields: [] },
  ofCard: { id: 'of card', voice: VOICE, form: 'du', humanFields: [] },
  ofNarration: { id: 'of kind', voice: { lineKind: 'narration' }, form: 'Sie', humanFields: [] },
};
const CHANGED: Record<keyof Facts, ChangedFact> = {
  card: {
    fact: 'character',
    card: MIRA,
    others: OTHERS.map(({ sourceName: source, aliases }) => ({ source, aliases })),
  },
  term: { fact: 'term', source: 'Tower' },
  ofCard: { fact: 'address', voice: VOICE },
  ofNarration: { fact: 'address', voice: { lineKind: 'narration' } },
};

const by = (speaker: string) => ({ speakerState: 'named', speaker }) as const;
const UNSPOKEN = { kind: 'narration', speakerState: 'none', speaker: null } as const;
const LINES: (RequestLine & TouchLine)[] = [
  { id: 'said by her', ...by('Mira') },
  { id: 'said by her, naming her', ...by('Mira'), source: 'I am Mira.' },
  { id: 'narration said by her', ...by('Mira'), kind: 'narration' as const },
  { id: 'names her', source: 'Where is Mira?' },
  { id: 'names her otherwise', source: 'Where is the Captain?' },
  { id: "holds her name in another's", source: 'Where is Mirabel?' },
  { id: 'holds the term', source: 'To the Tower.' },
  { id: 'shows the term as its speaker', speakerDisplay: 'Tower' },
  { id: 'narration nobody speaks', ...UNSPOKEN },
  { id: 'narration naming her', ...UNSPOKEN, source: 'Mira left.' },
  { id: 'system text', ...UNSPOKEN, kind: 'system' as const },
  { id: 'narration of an unknown speaker', ...UNSPOKEN, speakerState: 'not_in_files' as const },
].map((line) => ({
  sceneId: null,
  position: 0,
  kind: 'dialogue',
  ...by('Oren'),
  speakerDisplay: null,
  source: 'Hello.',
  sourceRevision: 1,
  isClosed: false,
  translation: null,
  ...line,
}));

/** The request for the line alone. */
function requestFor(line: RequestLine, { card, term, ofCard, ofNarration }: Facts): string {
  const characters = [card, ...OTHERS];
  const addresses = [ofCard, ofNarration];
  const { names, unspoken } = promptFacts({ version: 1, characters, terms: [term], addresses });
  const { prompt } = sceneRequest([line], { from: 0, until: 1 }, names, unspoken);
  return prompt === null ? '' : translatorUserPrompt(prompt);
}

describe('the lines a change touches are those whose request tells the fact otherwise since', () => {
  const NOTES = [null, '', ' ', 'n', 'p'];
  test.each<[keyof Facts, string, (string | null)[]]>([
    ['card', 'gender', [null, 'male', 'female', 'not_shown']],
    ['card', 'description', [null, 'd', 'e']],
    ['card', 'name', [null, 'M', 'N']],
    ['card', 'manner', [null, 'm', 'k']],
    ['card', 'note', NOTES],
    ['term', 'target', [null, 'T', 'U']],
    ['term', 'note', NOTES],
    ['ofCard', 'form', [null, 'du', 'Sie']],
    ['ofNarration', 'form', [null, 'du', 'Sie']],
  ])('%s: %s', (fact, field, values) => {
    const states = values.flatMap((value) => [[], [field]].map((marks) => ({ value, marks })));
    const withValue = (value: string | null, humanFields: string[]): Facts => {
      return { ...FACTS, [fact]: { ...FACTS[fact], [field]: value, humanFields } };
    };
    for (const { value: before, marks } of states) {
      for (const after of values) {
        const [old, present] = [withValue(before, marks), withValue(after, [field])];
        const change = { before: { [field]: before }, after: { [field]: after } };
        const touches = touchesOf({ ...change, humanBefore: marks }, CHANGED[fact]);
        const touched = LINES.filter((line) => isTouched(line, touches));
        const retold = LINES.filter((line) => requestFor(line, old) !== requestFor(line, present));
        const told = { ...change, marks };
        expect({ ...told, lines: touched.map(({ id }) => id) }).toEqual({
          ...told,
          lines: retold.map(({ id }) => id),
        });
      }
    }
  });
});
