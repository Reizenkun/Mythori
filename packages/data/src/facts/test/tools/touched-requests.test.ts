import type { Gender } from '@mythori/shared/types/project/facts.ts';
import { describe, expect, test } from 'vitest';
import type { RequestLine } from '../../../translation/index.ts';
import { promptFacts, sceneRequest, translatorUserPrompt } from '../../../translation/index.ts';
import { formsAfter } from '../../tools/term-forms.ts';
import { isTouched, touchesOf } from '../../tools/touched.ts';
import type { AddressView, CharacterView, TermView } from '../../types/facts.ts';
import type { ChangedFact, TouchLine } from '../../types/touched.ts';

// The touched lines are told by a rule of their own, and the translator's request is made by
// another: here the two are held against each other.

interface Facts {
  card: CharacterView;
  /** The one the title is said of. */
  bearer: CharacterView;
  term: TermView;
  unspacedTerm: TermView;
  title: TermView;
  ofCard: AddressView;
  ofNarration: AddressView;
}

const OF_NOBODY = {
  isRole: false,
  gender: null,
  description: null,
  manner: null,
  note: null,
  humanFields: [],
};
function otherCard(sourceName: string, gender: Gender | null = null): CharacterView {
  const names = { id: sourceName, sourceName, aliases: [], name: null };
  return { ...OF_NOBODY, ...names, isSpeaker: true, gender };
}
const OREN = otherCard('Oren', 'female');
const MIRABEL = otherCard('Mirabel', 'male');
const MINATOGAWA = otherCard('港川');
const namesOfCard = ({ sourceName: source, aliases }: CharacterView) => ({ source, aliases });
const MIRA = { source: 'Mira', aliases: ['Captain'] };
const VOICE = { speakerId: 'card', sourceName: MIRA.source };
const [EARLY, LATE] = ['early scene', 'late scene'];
const SCENE_ORDER = new Map([EARLY, LATE].map((id, place) => [id, place]));

/** The card bears the title in the scene alone, or in the whole game. */
function bearing(characterId: string, scene: string | null = null): TermView['bearers'][number] {
  return { characterId, sourceName: characterId, firstSceneId: scene, lastSceneId: scene };
}

const TERM = { termKind: null, bearers: [], target: 'T', forms: {}, note: 'n', humanFields: [] };
/** A term that holds another; nobody has translated it yet. */
const LONGER_TERM: TermView = { ...TERM, id: 'longer term', source: '港町', target: null };
const FACTS: Facts = {
  card: {
    id: 'card',
    sourceName: MIRA.source,
    aliases: MIRA.aliases,
    isSpeaker: true,
    isRole: false,
    gender: 'female',
    description: 'd',
    name: 'M',
    manner: 'm',
    note: 'n',
    humanFields: [],
  },
  bearer: OREN,
  term: { ...TERM, id: 'term', source: 'Tower' },
  unspacedTerm: { ...TERM, id: 'unspaced term', source: '港' },
  title: {
    ...TERM,
    id: 'title',
    source: 'Keeper',
    termKind: 'person',
    bearers: [bearing('Oren')],
    target: 'K',
    forms: { male: 'Km', female: 'Kf' },
  },
  ofCard: { id: 'of card', voice: VOICE, form: 'du', humanFields: [] },
  ofNarration: { id: 'of kind', voice: { lineKind: 'narration' }, form: 'Sie', humanFields: [] },
};
const CHANGED: Record<keyof Facts, ChangedFact> = {
  card: {
    fact: 'character',
    card: MIRA,
    others: [OREN, MIRABEL, MINATOGAWA].map(namesOfCard),
    titles: [],
    narrated: [],
  },
  bearer: {
    fact: 'character',
    card: namesOfCard(OREN),
    others: [MIRA, ...[MIRABEL, MINATOGAWA].map(namesOfCard)],
    titles: [{ source: 'Keeper', others: [] }],
    narrated: [],
  },
  term: { fact: 'term', source: 'Tower', others: [] },
  unspacedTerm: { fact: 'term', source: '港', others: ['港川', LONGER_TERM.source] },
  title: { fact: 'term', source: 'Keeper', others: [] },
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
  { id: 'holds the term without spaces', source: '港へ行こう。' },
  { id: 'holds it only in a name', source: '港川が来た。' },
  { id: 'holds it only in a longer term', source: '港町へ行こう。' },
  { id: 'shows a name that holds it as its speaker', speakerDisplay: '港川' },
  { id: 'holds the title', ...by('Mira'), source: 'Ask the Keeper.' },
  { id: 'shows the title as its speaker', ...by('Mira'), speakerDisplay: 'Keeper' },
  { id: 'holds the title late', ...by('Mira'), source: 'The Keeper left.', sceneId: LATE },
  { id: 'narration nobody speaks', ...UNSPOKEN },
  { id: 'narration naming her', ...UNSPOKEN, source: 'Mira left.' },
  { id: 'system text', ...UNSPOKEN, kind: 'system' as const },
  { id: 'narration of an unknown speaker', ...UNSPOKEN, speakerState: 'not_in_files' as const },
].map((line) => ({
  sceneId: EARLY,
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

/** The request for the line alone, in its scene. */
function requestFor(line: RequestLine & TouchLine, facts: Facts): string {
  const { card, bearer, term, unspacedTerm, title, ofCard, ofNarration } = facts;
  const view = {
    version: 1,
    characters: [card, bearer, MIRABEL, MINATOGAWA],
    terms: [term, unspacedTerm, LONGER_TERM, title],
    addresses: [ofCard, ofNarration],
  };
  const { names, unspoken } = promptFacts(view, line.sceneId ?? '', SCENE_ORDER);
  const { prompt } = sceneRequest([line], { from: 0, until: 1 }, names, unspoken);
  return prompt === null ? '' : translatorUserPrompt(prompt);
}

/** The facts with the value in the field of one; each form of a title is a field of its own. */
function factsWith(fact: keyof Facts, field: string, value: unknown, marks: string[]): Facts {
  const [name, gender] = field.split('.');
  const set =
    gender === undefined
      ? { [field]: value }
      : { [name ?? '']: formsAfter(FACTS.title.forms, { [gender]: value }) };
  return { ...FACTS, [fact]: { ...FACTS[fact], ...set, humanFields: marks } };
}

/**
 * The lines a human's change of the field touches, and those whose request tells the facts
 * otherwise since; `marks` are the fields a human had set before it.
 */
function linesOf(
  [fact, field]: [keyof Facts, string],
  [before, after]: [unknown, unknown],
  marks: string[] = [],
) {
  const [old, present] = [
    factsWith(fact, field, before, marks),
    factsWith(fact, field, after, [field]),
  ];
  const change = { before: { [field]: before }, after: { [field]: after }, humanBefore: marks };
  const touches = touchesOf(change, CHANGED[fact]);
  const idsOf = (isOne: (line: (typeof LINES)[number]) => boolean) =>
    LINES.filter(isOne).map(({ id }) => id);
  return {
    touched: idsOf((line) => isTouched(line, touches)),
    retold: idsOf((line) => requestFor(line, old) !== requestFor(line, present)),
  };
}

describe('the lines a change touches are those whose request tells the fact otherwise since', () => {
  const NOTES = [null, '', ' ', 'n', 'p'];
  test.each<[keyof Facts, string, unknown[]]>([
    ['card', 'gender', [null, 'male', 'female', 'not_shown']],
    ['card', 'isRole', [false, true]],
    ['card', 'description', [null, 'd', 'e']],
    ['card', 'name', [null, 'M', 'N']],
    ['card', 'manner', [null, 'm', 'k']],
    ['card', 'note', NOTES],
    ['bearer', 'gender', [null, 'male', 'female']],
    ['term', 'target', [null, 'T', 'U']],
    ['term', 'note', NOTES],
    ['unspacedTerm', 'target', [null, 'T', 'U']],
    ['unspacedTerm', 'note', NOTES],
    ['title', 'termKind', ['person', 'place']],
    ['title', 'bearers', [[], [bearing('Oren')]]],
    ['title', 'forms.female', [null, 'Kf', 'Kw']],
    ['title', 'note', NOTES],
    ['ofCard', 'form', [null, 'du', 'Sie']],
    ['ofNarration', 'form', [null, 'du', 'Sie']],
  ])('%s: %s', (fact, field, values) => {
    const states = values.flatMap((value) => [[], [field]].map((marks) => ({ value, marks })));
    for (const { value: before, marks } of states) {
      for (const after of values) {
        const { touched, retold } = linesOf([fact, field], [before, after], marks);
        const told = { before, after, marks };
        expect({ ...told, lines: touched }).toEqual({ ...told, lines: retold });
      }
    }
  });
});

// A change of a title is held to touch every line with the title, and the form of its bearers is
// told only where all of them are of one gender: more lines are touched than retold, never fewer.
describe('the lines with a title that a change touches though their request stays the same', () => {
  const EARLIER = ['holds the title', 'shows the title as its speaker'];
  const ALL = [...EARLIER, 'holds the title late'];
  const OF_OREN = [bearing('Oren')];
  const WITH = (...others: TermView['bearers']) => [...OF_OREN, ...others];
  test.each<[string, [keyof Facts, string], [unknown, unknown], string[]]>([
    ['it names a place, where nobody had said what', ['title', 'termKind'], [null, 'place'], ALL],
    [
      'a second bearer has the same gender',
      ['title', 'bearers'],
      [OF_OREN, WITH(bearing('card'))],
      ALL,
    ],
    ['a second bearer has another', ['title', 'bearers'], [OF_OREN, WITH(bearing('Mirabel'))], []],
    [
      'another bears it late too',
      ['title', 'bearers'],
      [OF_OREN, WITH(bearing('Mirabel', LATE))],
      EARLIER,
    ],
    ['it is borne early alone', ['title', 'bearers'], [OF_OREN, [bearing('Oren', EARLY)]], EARLIER],
    ['the form is of a gender no bearer has', ['title', 'forms.male'], ['Km', 'Kx'], ALL],
    ['the form was the translation', ['title', 'forms.female'], ['K', null], ALL],
    ['the form is told in place of the translation', ['title', 'target'], ['K', 'L'], ALL],
    ['the bearer has a gender with no form', ['bearer', 'gender'], [null, 'other'], ALL],
    ['the bearer has a gender nobody sees', ['bearer', 'gender'], [null, 'not_shown'], ALL],
  ])('%s', (_, field, values, unchanged) => {
    const { touched, retold } = linesOf(field, values);
    expect(retold.filter((id) => !touched.includes(id))).toEqual([]);
    expect(touched.filter((id) => !retold.includes(id))).toEqual(unchanged);
  });
});
