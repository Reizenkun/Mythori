import { randomUUIDv7 } from 'node:crypto';
import {
  FACT_LIST_LIMIT,
  FACT_TEXT_MAX_CHARACTERS,
} from '@mythori/shared/schemas/project/facts.ts';
import { KEY_MAX_CHARACTERS } from '@mythori/shared/schemas/project/projects.ts';
import { projectLanguages } from '../../database/index.ts';
import type { TestDatabase } from '../../test-database/index.ts';
import { insertTestProject } from '../../test-database/index.ts';
import type { NewAddress, NewCharacter, NewFacts, NewTerm } from '../types/facts.ts';

/** The two languages a project of these tests is translated into. */
export const LANGUAGE = 'ko';
export const OTHER_LANGUAGE = 'fr';

type FactLists = Partial<Pick<NewFacts, 'characters' | 'terms' | 'addresses'>>;

/** A project of the test's own into the two languages, with no fact: its id. */
export async function newProject(
  owner: Pick<TestDatabase, 'db' | 'userId' | 'workspaceId'>,
): Promise<string> {
  const { db, userId } = owner;
  const projectId = await insertTestProject(db, owner);
  const languages = [LANGUAGE, OTHER_LANGUAGE];
  await db
    .insert(projectLanguages)
    .values(languages.map((language) => ({ projectId, language, addedBy: userId })));
  return projectId;
}

/** The lists as new facts of the project in the first language; a list not given is empty. */
export function newFacts(projectId: string, lists: FactLists = {}): NewFacts {
  return { projectId, language: LANGUAGE, characters: [], terms: [], addresses: [], ...lists };
}

// Each of these says only what every fact of its kind must, others' fields to change it.
export function newCharacter(values: Partial<NewCharacter> = {}): NewCharacter {
  return {
    id: randomUUIDv7(),
    sourceName: '灯台守',
    aliases: [],
    gender: null,
    description: null,
    name: null,
    manner: null,
    note: null,
    humanFields: [],
    ...values,
  };
}

export function newTerm(values: Partial<NewTerm> = {}): NewTerm {
  return {
    id: randomUUIDv7(),
    source: '港',
    termKind: null,
    target: null,
    forbidden: [],
    note: null,
    humanFields: [],
    ...values,
  };
}

export function newAddress(values: Partial<NewAddress> = {}): NewAddress {
  return {
    id: randomUUIDv7(),
    voice: { lineKind: 'narration' },
    form: '당신',
    quote: null,
    humanFields: [],
    ...values,
  };
}

/** A card, a term and a form of address of each voice, with every field given. */
export function fullFacts(projectId: string): NewFacts {
  const card = newCharacter({
    aliases: ['おじさん', '𠮷'],
    gender: 'male',
    description: 'Keeps the lighthouse alone.',
    name: '등대지기',
    manner: 'Говорит коротко.',
    note: 'never smiles',
    humanFields: ['name', 'gender'],
  });
  const term = newTerm({
    termKind: 'place',
    target: '항구',
    forbidden: ['항만', '부두'],
    note: 'the old one',
    humanFields: ['note', 'termKind', 'target'],
  });
  const ofSpeaker = newAddress({
    voice: { speakerId: card.id },
    form: '자네',
    quote: 'お前さん',
    humanFields: ['form'],
  });
  const ofKind = newAddress({ quote: 'あなた' });
  return newFacts(projectId, {
    characters: [card],
    terms: [term],
    addresses: [ofSpeaker, ofKind],
  });
}

/** Every text of a fact by its path in the new facts: its greatest length, and facts with it. */
export const TEXTS: [string, number, (text: string) => FactLists][] = [
  [
    'characters.0.sourceName',
    KEY_MAX_CHARACTERS,
    (sourceName) => ({ characters: [newCharacter({ sourceName })] }),
  ],
  [
    'characters.0.aliases.0',
    KEY_MAX_CHARACTERS,
    (alias) => ({ characters: [newCharacter({ aliases: [alias] })] }),
  ],
  [
    'characters.0.description',
    FACT_TEXT_MAX_CHARACTERS,
    (description) => ({ characters: [newCharacter({ description })] }),
  ],
  ['characters.0.name', KEY_MAX_CHARACTERS, (name) => ({ characters: [newCharacter({ name })] })],
  [
    'characters.0.manner',
    FACT_TEXT_MAX_CHARACTERS,
    (manner) => ({ characters: [newCharacter({ manner })] }),
  ],
  [
    'characters.0.note',
    FACT_TEXT_MAX_CHARACTERS,
    (note) => ({ characters: [newCharacter({ note })] }),
  ],
  ['terms.0.source', FACT_TEXT_MAX_CHARACTERS, (source) => ({ terms: [newTerm({ source })] })],
  ['terms.0.target', FACT_TEXT_MAX_CHARACTERS, (target) => ({ terms: [newTerm({ target })] })],
  [
    'terms.0.forbidden.0',
    FACT_TEXT_MAX_CHARACTERS,
    (word) => ({ terms: [newTerm({ forbidden: [word] })] }),
  ],
  ['terms.0.note', FACT_TEXT_MAX_CHARACTERS, (note) => ({ terms: [newTerm({ note })] })],
  ['addresses.0.form', FACT_TEXT_MAX_CHARACTERS, (form) => ({ addresses: [newAddress({ form })] })],
  [
    'addresses.0.quote',
    FACT_TEXT_MAX_CHARACTERS,
    (quote) => ({ addresses: [newAddress({ quote })] }),
  ],
];

/** A list of one text more than a fact takes. */
export const LONG_LIST = Array.from({ length: FACT_LIST_LIMIT + 1 }, () => '港');
