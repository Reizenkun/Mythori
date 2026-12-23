import { describe, expect, test } from 'vitest';
import {
  cardNameOf,
  isPlayer,
  names,
  rivalsOf,
  withCardNames,
} from '../../../tools/names/card-names.ts';
import type { GlossaryTerm } from '../../../types/card-names.ts';

// A card says «Ай», and the glossary `Ai → Эй` and phrases built on it.

const ai = { id: 'Ai', name: 'Ай' };
const marina = { id: 'Marina', name: 'Карина' };
const kosima = { id: 'Kosima', name: 'Косима' };
const term = (source: string, target: string, forbidden: string[] = []): GlossaryTerm => ({
  source,
  target,
  forbidden,
});
const given = (terms: GlossaryTerm[], cards = [ai, marina, kosima]) =>
  withCardNames(terms, cards).map((t) => `${t.source} → ${t.target}`);

describe('the glossary as the prompts give it', () => {
  test('a term for a character’s bare name gives way to the card', () => {
    expect(given([term('Ai', 'Эй'), term('Marina', 'Марина')])).toEqual([
      'Ai → Ай',
      'Marina → Карина',
    ]);
  });

  test('a phrase built on the name takes the card’s form, as it declines', () => {
    const terms = [
      term('Ai', 'Эй'),
      term("Ai's parents", 'родители Эй'),
      term('Marina', 'Марина'),
      term('Ms. Marina', 'госпожа Марина'),
      term('Marina-style ramen', 'рамен по-мариновски'),
    ];
    expect(given(terms)).toEqual([
      'Ai → Ай',
      "Ai's parents → родители Ай",
      'Marina → Карина',
      'Ms. Marina → госпожа Карина',
      'Marina-style ramen → рамен по-кариновски',
    ]);
  });

  test('a phrase in the card’s name, in any case, is as stored', () => {
    expect(given([term('Kosima', 'Косима'), term("Kosima's tree", 'дерево Косимы')])).toEqual([
      'Kosima → Косима',
      "Kosima's tree → дерево Косимы",
    ]);
  });

  test('a phrase in which the other name stays is left out: the translator writes it with the card’s', () => {
    const lune = { id: 'Lune', name: 'Луна' };
    expect(given([term('Lune', 'Люне'), term("Lune's boat", 'лодка Люнэ')], [lune])).toEqual([
      'Lune → Луна',
    ]);
  });

  test('a form a person forbade is another name too', () => {
    const terms = [term('Ai', 'Ай', ['Эй']), term("Ai's mother", 'мать Эй')];
    expect(rivalsOf(ai, terms)).toEqual(['Эй']);
    expect(given(terms)).toEqual(['Ai → Ай', "Ai's mother → мать Ай"]);
  });

  test('a card’s name that holds the other name with letters more is no other name in a phrase', () => {
    const minamiko = { id: 'Minamiko', name: 'Минамико' };
    const forbidden = [
      term('Minamiko', 'Минамико', ['Минами']),
      term("Minamiko's house", 'дом Минамико'),
    ];
    expect(given(forbidden, [minamiko])).toEqual([
      'Minamiko → Минамико',
      "Minamiko's house → дом Минамико",
    ]);
    const written = [
      term('Minamiko', 'Минами'),
      term("Minamiko's house", 'дом Минами'),
      term("Minamiko's room", 'комната Минамико'),
    ];
    expect(given(written, [minamiko])).toEqual([
      'Minamiko → Минамико',
      "Minamiko's house → дом Минамико",
      "Minamiko's room → комната Минамико",
    ]);
  });

  test('the rest is as stored: other terms, a word that only begins with a name, a character without a card name', () => {
    const terms = [
      term('Airy Hill', 'Ветреный холм'),
      term('station', 'станция'),
      term('Shigeru', 'Шигеру'),
    ];
    expect(given(terms)).toEqual([
      'Airy Hill → Ветреный холм',
      'station → станция',
      'Shigeru → Шигеру',
    ]);
  });

  test('another character whose name begins with the other name keeps theirs', () => {
    const rin = { id: 'Rin', name: 'Рин' };
    const linda = { id: 'Linda', name: 'Линда' };
    expect(given([term('Rin', 'Лин'), term('Rin and Linda', 'Лин и Линда')], [rin, linda])).toEqual(
      ['Rin → Рин', 'Rin and Linda → Рин и Линда'],
    );
  });

  test('in scripts without spaces the name is found and written anew where it stands', () => {
    const mio = { id: '澪', name: '미오' };
    expect(given([term('澪', '레이'), term('澪の駅', '레이의 역')], [mio])).toEqual([
      '澪 → 미오',
      '澪の駅 → 미오의 역',
    ]);
  });
});

test('a name counts as a whole word in a script with spaces, anywhere in one without', () => {
  expect(names('Did you see Rin?', 'Rin')).toBe(true);
  expect(names("That's Rin's house.", 'Rin')).toBe(true);
  expect(names('During the festival.', 'Rin')).toBe(false);
  expect(names('A Ring of Rinse.', 'Rin')).toBe(false);
  expect(names('澪は笑った。', '澪')).toBe(true);
  expect(names('Good morning, <player>!', '<player>')).toBe(true);
});

describe('the cards whose names the translation keeps', () => {
  const card = (id: string, aliases: string[] = []) => ({ id, aliases });

  test("the player's card goes by its id or by the game's placeholder, and no other does", () => {
    expect(isPlayer(card('Player', ['<player>']))).toBe(true);
    expect(isPlayer(card('主人公'))).toBe(true);
    expect(isPlayer(card('Hero of the Day', ['<name>']))).toBe(true);
    expect(isPlayer(card('Mira'))).toBe(false);
    expect(isPlayer(card('Young Player', ['Old Man']))).toBe(false);
    // Any language's word, any engine's token.
    for (const id of ['玩家', '主角', '주인공', 'Игрок', 'Spieler', 'Jugadora', 'Joueur']) {
      expect(isPlayer(card(id))).toBe(true);
    }
    for (const alias of ['[name]', '{hero}', '%playername%', '$PLAYER', '\\n[1]']) {
      expect(isPlayer(card('Somebody', [alias]))).toBe(true);
    }
    for (const alias of ['???', '？？？', 'Mr. Tanaka', '100%']) {
      expect(isPlayer(card('Somebody', [alias]))).toBe(false);
    }
  });

  test('are those with a name in letters on both sides, and not the player', () => {
    expect(cardNameOf({ ...card('Mira'), nameTarget: ' Мира ' })).toEqual({
      id: 'Mira',
      name: 'Мира',
    });
    const none = [
      { ...card('Mira'), nameTarget: null },
      { ...card('Mira'), nameTarget: '???' },
      { ...card('???'), nameTarget: 'Мира' },
      { ...card('Mira', ['<player>']), nameTarget: 'Мира' },
    ];
    expect(none.map(cardNameOf)).toEqual([null, null, null, null]);
  });
});
