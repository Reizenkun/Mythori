import { FACTS_BUNDLE_FORMAT } from '@mythori/shared/contract/facts-bundle.ts';
import { termKind } from '@mythori/shared/schemas/project/facts.ts';
import { lineKind } from '@mythori/shared/schemas/project/normalized.ts';
import type { FactsBundle } from '@mythori/shared/types/project/facts-bundle.ts';
import type { StoredTerm } from '../types/card-names.ts';
import type { EarlierAddress, EarlierCharacter, EarlierRows } from '../types/earlier.ts';
import type { LeftOut, MappedFacts } from '../types/earlier-read.ts';
import {
  cardTexts,
  isBlank,
  lockedFieldsOf,
  otherNamesOf,
  termsWithSource,
  textOrNull,
} from './names/stored-names.ts';

type BundleCharacter = FactsBundle['characters'][number];

const GENDERS: ReadonlyMap<string, BundleCharacter['gender']> = new Map([
  ['m', 'male'],
  ['f', 'female'],
  ['other', 'other'],
]);

/** The fields of a card a person can lock, as the file names them and as the bundle does. */
const LOCKED_FIELDS: ReadonlyArray<readonly [string, BundleCharacter['byHuman'][number]]> = [
  ['gender', 'gender'],
  ['personality', 'description'],
  ['nameTarget', 'name'],
  ['speechStyle', 'manner'],
  ['translationNotes', 'note'],
];

/** What the speaker of a text nobody says begins with, before the kind of its line. */
const KIND_PREFIX = 'kind:';
const BY_USER = 'user';

type LeftOutReason = keyof MappedFacts['addresses'];
type LeftOutAddress = { address: EarlierAddress; reason: LeftOutReason };

interface FactsOfProject {
  /** Not checked yet: the file may hold what the bundle's schema does not take. */
  facts: unknown;
  mapped: MappedFacts;
}

/**
 * Makes the bundle of a project's characters, terms and forms of address from the rows of the
 * file, each value with whether a person set it. What is left out is counted.
 */
export function factsBundleOf(
  rows: EarlierRows,
  { mark, language }: { mark: string; language: string },
): FactsOfProject {
  const cards = rows.characters.filter(({ id }) => !isBlank(id));
  const nameless = rows.characters.filter(({ id }) => isBlank(id));
  const characters = cards.map(characterOf);
  // As a human or a model wrote them: one that writes a character's name otherwise than its card is
  // for a human to settle, and his word is not changed under his mark.
  const terms = termsWithSource(rows.glossary);
  const { kept, leftOut } = addressesOf(rows.addresses, cards);
  const emptyByHuman = characters.filter(
    ({ gender, byHuman }) => gender === null && byHuman.includes('gender'),
  );
  return {
    facts: {
      format: FACTS_BUNDLE_FORMAT,
      mark,
      language,
      characters,
      terms: terms.map(termOf),
      addresses: kept.map(addressOf),
    },
    mapped: {
      cardsWithoutName: {
        all: nameless.length,
        byHuman: nameless.filter((card) => lockedFieldsOf(card).length > 0).length,
      },
      termsWithoutSource: rows.glossary.length - terms.length,
      cardsWithLockedEmptyGender: emptyByHuman.length,
      addresses: {
        towardOne: countOf(leftOut, 'towardOne'),
        withoutCard: countOf(leftOut, 'withoutCard'),
        ofUnknownKind: countOf(leftOut, 'ofUnknownKind'),
      },
    },
  };
}

function characterOf(character: EarlierCharacter): BundleCharacter {
  const { id, gender, nameTarget } = character;
  const locked = lockedFieldsOf(character);
  const texts = cardTexts(character, locked);
  return {
    key: id,
    sourceName: id,
    aliases: otherNamesOf(character),
    gender: GENDERS.get(gender ?? '') ?? null,
    description: textOrNull(texts.personality),
    name: textOrNull(nameTarget),
    manner: textOrNull(texts.speechStyle),
    note: textOrNull(texts.translationNotes),
    // A field a person locked and left empty is his word too.
    byHuman: LOCKED_FIELDS.filter(([field]) => locked.includes(field)).map(([, name]) => name),
  };
}

function termOf({ id, source, kind, target, forbidden, note, locked }: StoredTerm): object {
  return {
    key: String(id),
    source,
    termKind: termKind.safeParse(kind).data ?? null,
    target: textOrNull(target),
    // A blank form forbids nothing.
    forbidden: forbidden.filter((form) => !isBlank(form)),
    note: textOrNull(note),
    isByHuman: locked === 1,
  };
}

/** The forms of address the bundle can take, and those it cannot, each with the first reason. */
function addressesOf(
  addresses: readonly EarlierAddress[],
  characters: readonly EarlierCharacter[],
): {
  kept: EarlierAddress[];
  leftOut: LeftOutAddress[];
} {
  const cards = new Set(characters.map(({ id }) => id));
  const kept: EarlierAddress[] = [];
  const leftOut: LeftOutAddress[] = [];
  for (const address of addresses) {
    const reason = whyLeftOut(address, cards);
    if (reason === null) {
      kept.push(address);
    } else {
      leftOut.push({ address, reason });
    }
  }
  return { kept, leftOut };
}

function whyLeftOut(
  { speaker, toward }: EarlierAddress,
  cards: ReadonlySet<string>,
): LeftOutReason | null {
  if (toward !== '') {
    return 'towardOne';
  }
  const kind = kindNamedBy(speaker);
  if (kind === null) {
    return cards.has(speaker) ? null : 'withoutCard';
  }
  return lineKind.safeParse(kind).success ? null : 'ofUnknownKind';
}

function addressOf({ speaker, form, origin, quote }: EarlierAddress): object {
  const kind = kindNamedBy(speaker);
  return {
    // Kept forms are towards nobody named, so the speaker alone names each.
    key: speaker,
    voice: kind === null ? { characterKey: speaker } : { lineKind: kind },
    form,
    quote: textOrNull(quote),
    isByHuman: isByHuman(origin),
  };
}

/** The kind of the lines nobody says that the speaker stands for; null for a character. */
function kindNamedBy(speaker: string): string | null {
  return speaker.startsWith(KIND_PREFIX) ? speaker.slice(KIND_PREFIX.length) : null;
}

function countOf(leftOut: readonly LeftOutAddress[], wanted: LeftOutReason): LeftOut {
  const found = leftOut.filter(({ reason }) => reason === wanted);
  return {
    all: found.length,
    byHuman: found.filter(({ address }) => isByHuman(address.origin)).length,
  };
}

function isByHuman(origin: string): boolean {
  return origin === BY_USER;
}
